'use strict';

const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
const { getUserId } = require('../../shared/auth');
const { docClient, queryAll, batchGet, mapLimit } = require('../../shared/dynamo');
const { friendIdsOf } = require('../../shared/friendships');
const { blockedIdsOf } = require('../../shared/blocks');
const { ok, badRequest, notFound, serverError } = require('../../shared/response');
const { cellsAround, distanceM, validLatLng } = require('../../shared/geohash');
const { getGroup } = require('../../shared/groups');
const { aggregate, toScore, canSeeVisit, MIN_RATERS } = require('../../shared/scores');

const MAX_RESULTS = 50;
const RECENT_PER_MEMBER = 10;
const MAX_RECENT = 20;

const byScore = (a, b) => b.score.bayes - a.score.bayes || b.score.raters - a.score.raters;

/**
 * A group's leaderboard for its members: restaurants and dishes ranked by
 * Bayesian score over every member's user-scores rows (private visits
 * included), listed only at >= 3 member raters, top 50 each. With lat/lng,
 * restaurants are limited to the 9 geohash-5 cells around the point and
 * carry distanceM. recentVisits are members' visits the caller may see.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { groupId, lat, lng } = body;
    if (typeof groupId !== 'string' || !groupId) return badRequest('groupId is required');
    const near = lat !== undefined || lng !== undefined;
    if (near && !validLatLng(lat, lng)) return badRequest('lat and lng must be valid coordinates');

    const group = await getGroup(groupId);
    if (!group || !group.memberIds.includes(userId)) return notFound('Group not found');
    const members = group.memberIds;

    const [friendIds, blockedIds, rows, visits] = await Promise.all([
      friendIdsOf(userId),
      blockedIdsOf(userId),
      mapLimit(members, 8, (memberId) => queryAll({
        TableName: process.env.USER_SCORES_TABLE_NAME,
        KeyConditionExpression: 'userId = :u',
        ExpressionAttributeValues: { ':u': memberId },
      })),
      mapLimit(members, 8, async (memberId) => (await docClient.send(new QueryCommand({
        TableName: process.env.VISITS_TABLE_NAME,
        IndexName: 'user-index',
        KeyConditionExpression: 'userId = :u',
        ExpressionAttributeValues: { ':u': memberId },
        ScanIndexForward: false,
        Limit: RECENT_PER_MEMBER,
      }))).Items || []),
    ]);

    const byTarget = new Map();
    for (const r of rows.flat()) byTarget.set(r.targetKey, [...(byTarget.get(r.targetKey) || []), r]);
    const scored = [...byTarget.values()]
      .map((targetRows) => ({ row: targetRows[0], score: toScore(aggregate(targetRows)) }))
      .filter((t) => t.score.raters >= MIN_RATERS);
    const restaurantHits = scored.filter((t) => t.row.targetKey.startsWith('R#'));
    const dishHits = scored.filter((t) => t.row.targetKey.startsWith('D#')).sort(byScore).slice(0, MAX_RESULTS);

    const recent = visits.flat()
      .filter((v) => canSeeVisit(v, userId, friendIds, blockedIds))
      .sort((a, b) => (a.visitedAt < b.visitedAt ? 1 : -1))
      .slice(0, MAX_RECENT);

    const restaurantIds = new Set([
      ...[...restaurantHits, ...dishHits].map((t) => t.row.restaurantId),
      ...recent.map((v) => v.restaurantId),
    ]);
    const [restaurantRows, dishRows] = await Promise.all([
      batchGet(process.env.RESTAURANTS_TABLE_NAME, [...restaurantIds].map((restaurantId) => ({ restaurantId }))),
      batchGet(process.env.DISHES_TABLE_NAME, dishHits.map((t) => ({ dishId: t.row.dishId }))),
    ]);
    const restaurantsById = new Map(restaurantRows.map((r) => [r.restaurantId, r]));
    const dishesById = new Map(dishRows.map((d) => [d.dishId, d]));

    const cells = near && new Set(cellsAround(lat, lng));
    const restaurants = restaurantHits
      .map((t) => ({ restaurant: restaurantsById.get(t.row.restaurantId), score: t.score }))
      .filter((r) => r.restaurant && (!cells || cells.has(r.restaurant.gh5)))
      .map((r) => (near ? { ...r, distanceM: distanceM(lat, lng, r.restaurant.lat, r.restaurant.lng) } : r))
      .sort((a, b) => byScore(a, b) || (a.distanceM ?? 0) - (b.distanceM ?? 0))
      .slice(0, MAX_RESULTS);

    const dishes = dishHits
      .map((t) => ({ dish: dishesById.get(t.row.dishId), restaurant: restaurantsById.get(t.row.restaurantId), score: t.score }))
      .filter((d) => d.dish && d.restaurant);

    const recentVisits = recent.map((v) => ({ ...v, restaurant: restaurantsById.get(v.restaurantId) || null }));

    return ok({ group, members, restaurants, dishes, recentVisits });
  } catch (err) {
    console.error('groups-get error:', err);
    return serverError(err.message);
  }
};

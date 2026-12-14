'use strict';

const { QueryCommand } = require('@aws-sdk/lib-dynamodb');
const { getUserId } = require('../../shared/auth');
const { docClient, queryAll, batchGet, mapLimit } = require('../../shared/dynamo');
const { friendIdsOf } = require('../../shared/friendships');
const { blockedIdsOf } = require('../../shared/blocks');
const { ok, badRequest, serverError } = require('../../shared/response');
const { cellsAround, distanceM, validLatLng } = require('../../shared/geohash');
const { restaurantsInCells } = require('../../shared/tiles');
const { restaurantKey, globalRows } = require('../../shared/rollups');
const { aggregate, toScore, canSeeVisit, MIN_RATERS } = require('../../shared/scores');

const MAX_RESULTS = 100;
const RECENT_FROM = 25; // top-ranked restaurants scanned for recent visits
const RECENT_PER_RESTAURANT = 10;
const MAX_RECENT = 20;

// Every rated restaurant within the cells, scored over everyone.
async function everyoneRanked(cells) {
  const restaurants = await restaurantsInCells(cells);
  const scores = await globalRows(restaurants.map((r) => restaurantKey(r.restaurantId)));
  return restaurants
    .map((restaurant) => ({ restaurant, score: toScore(scores.get(restaurantKey(restaurant.restaurantId))) }))
    .filter((r) => r.score.raters >= MIN_RATERS);
}

// Friend raters per place come from friends' own rollups, a few rows each,
// far cheaper than scoring every restaurant in the area. A place is listed
// only if 3+ friends rated it, or the caller can see a friend's visit there:
// anything looser lets a lone private visit show up as "1 friend went here".
async function friendsRanked(cells, friendIds, callerId, blockedIds) {
  const friends = [...friendIds];
  const [rows, visits] = await Promise.all([
    mapLimit(friends, 8, (friendId) => queryAll({
      TableName: process.env.USER_SCORES_TABLE_NAME,
      KeyConditionExpression: 'userId = :u AND begins_with(targetKey, :r)',
      ExpressionAttributeValues: { ':u': friendId, ':r': 'R#' },
    })),
    mapLimit(friends, 8, (friendId) => queryAll({
      TableName: process.env.VISITS_TABLE_NAME,
      IndexName: 'user-index',
      KeyConditionExpression: 'userId = :u',
      ExpressionAttributeValues: { ':u': friendId },
    })),
  ]);

  const byRestaurant = new Map();
  for (const r of rows.flat().filter((x) => typeof x.mean === 'number')) {
    byRestaurant.set(r.restaurantId, [...(byRestaurant.get(r.restaurantId) || []), r]);
  }
  const seen = new Set(visits.flat()
    .filter((v) => canSeeVisit(v, callerId, friendIds, blockedIds))
    .map((v) => v.restaurantId));

  const listed = new Set(seen);
  for (const [id, raters] of byRestaurant) if (raters.length >= MIN_RATERS) listed.add(id);

  const inArea = new Set(cells);
  const restaurants = await batchGet(
    process.env.RESTAURANTS_TABLE_NAME,
    [...listed].map((restaurantId) => ({ restaurantId }))
  );
  return restaurants
    .filter((r) => inArea.has(r.gh5))
    .map((restaurant) => {
      const score = toScore(aggregate(byRestaurant.get(restaurant.restaurantId) || []));
      return { restaurant, score: score.mean === null ? { mean: null, raters: 0 } : score };
    });
}

/**
 * Top-rated restaurants in the 9 geohash-5 cells around a point, ranked by
 * Bayesian score, plus recent visits at the top places the caller may see.
 * `everyone` lists only places with >= 3 raters. `friends` lists places with
 * >= 3 friend raters, plus places where the caller can see a friend's visit;
 * those get `{ mean: null, raters: 0 }` and sort after scored places.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { lat, lng, scope } = body;
    if (!validLatLng(lat, lng)) return badRequest('lat and lng must be valid coordinates');
    if (scope !== 'friends' && scope !== 'everyone') return badRequest('scope must be friends or everyone');

    const cells = cellsAround(lat, lng);
    const [friendIds, blockedIds] = await Promise.all([friendIdsOf(userId), blockedIdsOf(userId)]);
    const ranked = scope === 'everyone' ? await everyoneRanked(cells) : await friendsRanked(cells, friendIds, userId, blockedIds);

    const restaurants = ranked
      .map((r) => ({ ...r, distanceM: distanceM(lat, lng, r.restaurant.lat, r.restaurant.lng) }))
      .sort((a, b) => (b.score.bayes ?? -1) - (a.score.bayes ?? -1)
        || b.score.raters - a.score.raters
        || a.distanceM - b.distanceM)
      .slice(0, MAX_RESULTS);

    const top = restaurants.slice(0, RECENT_FROM);
    const visits = (await mapLimit(top, 8, async ({ restaurant }) => {
      const { Items = [] } = await docClient.send(new QueryCommand({
        TableName: process.env.VISITS_TABLE_NAME,
        IndexName: 'restaurant-index',
        KeyConditionExpression: 'restaurantId = :r',
        ExpressionAttributeValues: { ':r': restaurant.restaurantId },
        ScanIndexForward: false,
        Limit: RECENT_PER_RESTAURANT,
      }));
      return Items;
    })).flat();

    const byId = new Map(top.map((r) => [r.restaurant.restaurantId, r.restaurant]));
    const recentVisits = visits
      .filter((v) => canSeeVisit(v, userId, friendIds, blockedIds))
      .filter((v) => scope === 'everyone' || friendIds.has(v.userId))
      .sort((a, b) => (a.visitedAt < b.visitedAt ? 1 : -1))
      .slice(0, MAX_RECENT)
      .map((v) => ({ ...v, restaurant: byId.get(v.restaurantId) }));

    return ok({ restaurants, recentVisits });
  } catch (err) {
    console.error('discover-nearby error:', err);
    return serverError(err.message);
  }
};

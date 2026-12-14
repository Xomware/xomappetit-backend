'use strict';

const { getUserId } = require('../../shared/auth');
const { queryAll, batchGet } = require('../../shared/dynamo');
const { isFriend } = require('../../shared/friendships');
const { blockExistsBetween } = require('../../shared/blocks');
const { ok, serverError } = require('../../shared/response');

/**
 * A user's visits, newest first, each with its `restaurant` attached.
 *   - No body / own userId: all of the caller's visits.
 *   - Another userId: public, plus friends-only if they're friends; nothing
 *     across a block in either direction.
 */
exports.handler = async (event) => {
  try {
    const callerId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const targetId = typeof body.userId === 'string' && body.userId ? body.userId : callerId;
    const isSelf = targetId === callerId;

    if (!isSelf && (await blockExistsBetween(callerId, targetId))) return ok({ visits: [] });

    let visits = await queryAll({
      TableName: process.env.VISITS_TABLE_NAME,
      IndexName: 'user-index',
      KeyConditionExpression: 'userId = :u',
      ExpressionAttributeValues: { ':u': targetId },
      ScanIndexForward: false,
    });
    if (!isSelf) {
      const allowed = (await isFriend(callerId, targetId)) ? ['public', 'friends'] : ['public'];
      visits = visits.filter((v) => allowed.includes(v.privacy));
    }

    const ids = [...new Set(visits.map((v) => v.restaurantId))];
    const restaurants = new Map(
      (await batchGet(process.env.RESTAURANTS_TABLE_NAME, ids.map((restaurantId) => ({ restaurantId }))))
        .map((r) => [r.restaurantId, r])
    );

    return ok({ visits: visits.map((v) => ({ ...v, restaurant: restaurants.get(v.restaurantId) || null })) });
  } catch (err) {
    console.error('visits-list error:', err);
    return serverError(err.message);
  }
};

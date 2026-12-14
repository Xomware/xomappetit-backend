'use strict';

const { getUserId } = require('../../shared/auth');
const { queryAll, batchGet } = require('../../shared/dynamo');
const { ok, serverError } = require('../../shared/response');
const { myScore } = require('../../shared/scores');

/** Restaurants the caller has visited, by their own mean, unrated last. */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);

    const rows = await queryAll({
      TableName: process.env.USER_SCORES_TABLE_NAME,
      KeyConditionExpression: 'userId = :u AND begins_with(targetKey, :r)',
      ExpressionAttributeValues: { ':u': userId, ':r': 'R#' },
    });
    const byId = new Map(
      (await batchGet(process.env.RESTAURANTS_TABLE_NAME, rows.map((r) => ({ restaurantId: r.restaurantId }))))
        .map((r) => [r.restaurantId, r])
    );

    const restaurants = rows
      .filter((r) => byId.has(r.restaurantId))
      .map((r) => ({ restaurant: byId.get(r.restaurantId), me: myScore(r), visitCount: r.count, lastAt: r.lastAt }))
      .sort((a, b) => (b.me?.mean ?? -1) - (a.me?.mean ?? -1) || (b.lastAt > a.lastAt ? 1 : -1));

    return ok({ restaurants });
  } catch (err) {
    console.error('restaurants-mine error:', err);
    return serverError(err.message);
  }
};

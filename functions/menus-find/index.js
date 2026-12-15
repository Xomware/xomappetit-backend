'use strict';

const { GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient, mapLimit } = require('../../shared/dynamo');
const { ensureDish } = require('../../shared/dishes');
const { findMenu } = require('../../shared/menu-finder');

// Under the Lambda's 180 s timeout, so a slow search still records its status.
const BUDGET_MS = 170_000;
const FINDER_USER = 'menu-finder';

const setMenu = (restaurantId, menu) => docClient.send(new UpdateCommand({
  TableName: process.env.RESTAURANTS_TABLE_NAME,
  Key: { restaurantId },
  UpdateExpression: 'SET #m = :m',
  ExpressionAttributeNames: { '#m': 'menu' },
  ExpressionAttributeValues: { ':m': { ...menu, checkedAt: new Date().toISOString() } },
}));

/**
 * Invoked asynchronously with `{ restaurantId }`. Searches the web for the
 * menu, saves its dishes, and sets the restaurant's `menu` to found, none or
 * failed. Never throws, so Lambda's async retries don't repeat a paid search.
 */
exports.handler = async ({ restaurantId }) => {
  try {
    const { Item: restaurant } = await docClient.send(new GetCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId },
    }));
    if (!restaurant) return;

    const { dishes, sourceUrl, model } = await findMenu(restaurant, AbortSignal.timeout(BUDGET_MS));
    await mapLimit(dishes, 8, (dish) => ensureDish(restaurantId, dish, FINDER_USER));
    await setMenu(restaurantId, dishes.length
      ? { status: 'found', sourceUrl, model, dishCount: dishes.length }
      : { status: 'none' });
  } catch (err) {
    console.error('menus-find error:', restaurantId, err);
    await setMenu(restaurantId, { status: 'failed', error: String(err.message).slice(0, 300) });
  }
};

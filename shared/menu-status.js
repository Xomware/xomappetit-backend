'use strict';

const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
const { docClient } = require('./dynamo');

const lambda = new LambdaClient({});

const HOUR = 60 * 60 * 1000;
// How long each status stands before a page view searches again. A search
// stuck at finding past the worker's 180 s timeout died without a status.
const RETRY_AFTER = { finding: 5 * 60 * 1000, failed: HOUR, none: 30 * 24 * HOUR };

function needsFind(menu, now = Date.now()) {
  if (!menu) return true;
  const wait = RETRY_AFTER[menu.status];
  return wait !== undefined && now - Date.parse(menu.checkedAt) > wait;
}

/**
 * Starts menus-find for the restaurant when its menu was never searched or
 * the last result is stale. Returns the menu to show: the new `finding`
 * status, or the current one. Concurrent page views start one search: the
 * claim is conditional on the menu being what this view read.
 */
async function startMenuFind(restaurant) {
  if (!needsFind(restaurant.menu)) return restaurant.menu;
  const finding = { status: 'finding', checkedAt: new Date().toISOString() };
  try {
    await docClient.send(new UpdateCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId: restaurant.restaurantId },
      UpdateExpression: 'SET #m = :m',
      ConditionExpression: restaurant.menu ? '#m = :prev' : 'attribute_not_exists(#m)',
      ExpressionAttributeNames: { '#m': 'menu' },
      ExpressionAttributeValues: { ':m': finding, ...(restaurant.menu && { ':prev': restaurant.menu }) },
    }));
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    return { status: 'finding', checkedAt: finding.checkedAt };
  }
  // A failed invoke leaves the menu at finding, which is retried after 5 min.
  await lambda.send(new InvokeCommand({
    FunctionName: process.env.MENUS_FIND_FUNCTION_NAME,
    InvocationType: 'Event',
    Payload: JSON.stringify({ restaurantId: restaurant.restaurantId }),
  })).catch((err) => console.error('menus-find invoke failed:', restaurant.restaurantId, err));
  return finding;
}

module.exports = { startMenuFind, needsFind, lambda };

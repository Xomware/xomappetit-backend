'use strict';

const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { LambdaClient, InvokeCommand } = require('@aws-sdk/client-lambda');
const { docClient } = require('./dynamo');

const lambda = new LambdaClient({});

// The user asks for each search, so none and failed can be retried at once.
// A search stuck at finding past the worker's 180 s timeout died without a
// status. A found menu is never searched again.
const RETRY_AFTER = { finding: 5 * 60 * 1000, failed: 0, none: 0 };

function needsFind(menu, now = Date.now()) {
  if (!menu) return true;
  const wait = RETRY_AFTER[menu.status];
  return wait !== undefined && now - Date.parse(menu.checkedAt) > wait;
}

/**
 * Starts menus-find for the restaurant unless a search is running or the
 * menu was found. Returns the menu to show: the new `finding`
 * status, or the current one. Concurrent requests start one search: the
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
  // A failed invoke leaves the menu at finding, which can be retried after 5 min.
  await lambda.send(new InvokeCommand({
    FunctionName: process.env.MENUS_FIND_FUNCTION_NAME,
    InvocationType: 'Event',
    Payload: JSON.stringify({ restaurantId: restaurant.restaurantId }),
  })).catch((err) => console.error('menus-find invoke failed:', restaurant.restaurantId, err));
  return finding;
}

module.exports = { startMenuFind, needsFind, lambda };

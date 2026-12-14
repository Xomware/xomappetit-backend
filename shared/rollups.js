'use strict';

const { PutCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient, queryAll, batchGet } = require('./dynamo');
const { userRestaurantRollup, userDishRollup, aggregate } = require('./scores');

const restaurantKey = (restaurantId) => `R#${restaurantId}`;
const dishKey = (dishId) => `D#${dishId}`;

const userRowsFor = (targetKey) => queryAll({
  TableName: process.env.USER_SCORES_TABLE_NAME,
  IndexName: 'target-index',
  KeyConditionExpression: 'targetKey = :t',
  ExpressionAttributeValues: { ':t': targetKey },
});

const visitsAt = (restaurantId) => queryAll({
  TableName: process.env.VISITS_TABLE_NAME,
  IndexName: 'restaurant-index',
  KeyConditionExpression: 'restaurantId = :r',
  ExpressionAttributeValues: { ':r': restaurantId },
  ScanIndexForward: false,
});

async function putOrDelete(tableName, key, item) {
  if (item) {
    await docClient.send(new PutCommand({ TableName: tableName, Item: item }));
  } else {
    await docClient.send(new DeleteCommand({ TableName: tableName, Key: key }));
  }
}

/**
 * Re-derive the caller's user-scores rows for a restaurant and the given
 * dishes, then the global scores rows for each of those targets.
 *
 * Both reads go through GSIs, which lag the write that triggered this, so
 * the caller passes the visit it just wrote (`written`) or the id it just
 * deleted (`deletedId`), and the freshly computed user row stands in for
 * whatever the target-index returns for this user.
 */
async function recomputeScores({ userId, restaurantId, dishIds, written, deletedId }) {
  const skip = written?.visitId || deletedId;
  const visits = (await queryAll({
    TableName: process.env.VISITS_TABLE_NAME,
    IndexName: 'restaurant-index',
    KeyConditionExpression: 'restaurantId = :r',
    FilterExpression: 'userId = :u',
    ExpressionAttributeValues: { ':r': restaurantId, ':u': userId },
  })).filter((v) => v.visitId !== skip);
  if (written) visits.push(written);

  const now = new Date().toISOString();
  const targets = [
    { targetKey: restaurantKey(restaurantId), rollup: userRestaurantRollup(visits) },
    ...[...new Set(dishIds)].map((dishId) => ({
      targetKey: dishKey(dishId),
      dishId,
      rollup: userDishRollup(visits, dishId),
    })),
  ];

  await Promise.all(targets.map(async ({ targetKey, dishId, rollup }) => {
    const mine = rollup && { userId, targetKey, restaurantId, dishId, ...rollup, updatedAt: now };
    await putOrDelete(process.env.USER_SCORES_TABLE_NAME, { userId, targetKey }, mine);

    const rows = (await userRowsFor(targetKey)).filter((r) => r.userId !== userId);
    if (mine) rows.push(mine);
    const global = rows.length && { targetKey, restaurantId, dishId, ...aggregate(rows), updatedAt: now };
    await putOrDelete(process.env.SCORES_TABLE_NAME, { targetKey }, global || null);
  }));
}

// Map<targetKey, row> of the caller's user-scores rows.
async function myRows(userId, targetKeys) {
  const rows = await batchGet(process.env.USER_SCORES_TABLE_NAME, targetKeys.map((targetKey) => ({ userId, targetKey })));
  return new Map(rows.map((r) => [r.targetKey, r]));
}

async function globalRows(targetKeys) {
  const rows = await batchGet(process.env.SCORES_TABLE_NAME, targetKeys.map((targetKey) => ({ targetKey })));
  return new Map(rows.map((r) => [r.targetKey, r]));
}

module.exports = {
  restaurantKey,
  dishKey,
  userRowsFor,
  visitsAt,
  recomputeScores,
  myRows,
  globalRows,
};

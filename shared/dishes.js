'use strict';

const { GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient, queryAll } = require('./dynamo');
const { nameKey, dishIdFor } = require('./names');

const MAX_NAME = 200;

// Creates the dish unless one with the same nameKey exists at this
// restaurant, in which case the existing row is returned unchanged.
async function ensureDish(restaurantId, { name, description, price }, userId) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  const key = nameKey(trimmed);
  if (!key || trimmed.length > MAX_NAME) throw new RangeError(`dish name must be 1-${MAX_NAME} characters with a letter or number`);

  const dish = {
    dishId: dishIdFor(restaurantId, key),
    restaurantId,
    name: trimmed,
    nameKey: key,
    description: typeof description === 'string' && description.trim() ? description.trim().slice(0, 1000) : undefined,
    price: typeof price === 'number' && price >= 0 ? price : undefined,
    createdByUserId: userId,
    createdAt: new Date().toISOString(),
  };
  try {
    await docClient.send(new PutCommand({
      TableName: process.env.DISHES_TABLE_NAME,
      Item: dish,
      ConditionExpression: 'attribute_not_exists(dishId)',
    }));
    return dish;
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    const { Item } = await docClient.send(new GetCommand({
      TableName: process.env.DISHES_TABLE_NAME,
      Key: { dishId: dish.dishId },
      ConsistentRead: true,
    }));
    return Item;
  }
}

const dishesAt = (restaurantId) => queryAll({
  TableName: process.env.DISHES_TABLE_NAME,
  IndexName: 'restaurant-index',
  KeyConditionExpression: 'restaurantId = :r',
  ExpressionAttributeValues: { ':r': restaurantId },
});

module.exports = { ensureDish, dishesAt };

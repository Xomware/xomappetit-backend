'use strict';

const { GetCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { ok, badRequest, notFound, serverError } = require('../../shared/response');
const { ensureDish } = require('../../shared/dishes');

const MAX_NAMES = 50;

/**
 * Add dishes to a restaurant: `{ restaurantId, names: [] }` for a batch, or
 * `{ restaurantId, name, description?, price? }` for one. Exact-name
 * duplicates return the existing dish.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { restaurantId } = body;
    if (typeof restaurantId !== 'string' || !restaurantId) return badRequest('restaurantId is required');

    let entries;
    if (Array.isArray(body.names)) {
      if (!body.names.length || body.names.length > MAX_NAMES) return badRequest(`names must have 1-${MAX_NAMES} entries`);
      entries = body.names.map((name) => ({ name }));
    } else if (body.name !== undefined) {
      entries = [{ name: body.name, description: body.description, price: body.price }];
    } else {
      return badRequest('name or names is required');
    }

    const { Item: restaurant } = await docClient.send(new GetCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId },
    }));
    if (!restaurant) return notFound('Restaurant not found');

    const dishes = [];
    for (const entry of entries) {
      const dish = await ensureDish(restaurantId, entry, userId);
      if (!dishes.some((d) => d.dishId === dish.dishId)) dishes.push(dish);
    }
    return ok({ dishes });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(err.message);
    console.error('dishes-add error:', err);
    return serverError(err.message);
  }
};

'use strict';

const { GetCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { ok, badRequest, notFound, serverError } = require('../../shared/response');

exports.handler = async (event) => {
  try {
    getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { restaurantId } = body;
    if (typeof restaurantId !== 'string' || !restaurantId) return badRequest('restaurantId is required');

    const { Item: restaurant } = await docClient.send(new GetCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId },
    }));
    if (!restaurant) return notFound('Restaurant not found');

    return ok({
      restaurant,
      scores: {
        me: null,
        friends: { mean: null, raters: 0 },
        everyone: { mean: null, raters: 0 },
        axes: { me: null, everyone: null },
      },
      dishes: [],
      myVisits: [],
      visibleVisits: [],
    });
  } catch (err) {
    console.error('restaurants-get error:', err);
    return serverError(err.message);
  }
};

'use strict';

const { GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { v4: uuidv4 } = require('uuid');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { created, badRequest, notFound, serverError } = require('../../shared/response');
const { readVisitFields, resolveDishRatings } = require('../../shared/visits');
const { recomputeScores } = require('../../shared/rollups');

/**
 * Log a visit to a restaurant with axis ratings and dish ratings. Dishes
 * given by name are created. Recomputes the caller's and global scores
 * for the restaurant and every rated dish.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { restaurantId } = body;
    if (typeof restaurantId !== 'string' || !restaurantId) return badRequest('restaurantId is required');
    const fields = readVisitFields(body);

    const { Item: restaurant } = await docClient.send(new GetCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId },
    }));
    if (!restaurant) return notFound('Restaurant not found');

    const now = new Date().toISOString();
    const visit = {
      visitId: uuidv4(),
      userId,
      restaurantId,
      ...fields,
      dishRatings: await resolveDishRatings(restaurantId, fields.dishRatings, userId),
      createdAt: now,
      updatedAt: now,
    };
    await docClient.send(new PutCommand({ TableName: process.env.VISITS_TABLE_NAME, Item: visit }));

    // The visit is saved either way, and the next write to this restaurant
    // re-derives everything, so a failed recompute shouldn't fail the request.
    try {
      await recomputeScores({
        userId,
        restaurantId,
        dishIds: visit.dishRatings.map((d) => d.dishId),
        written: visit,
      });
    } catch (err) {
      console.error('visits-log: score recompute failed', err);
    }

    return created({ visit });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(err.message);
    console.error('visits-log error:', err);
    return serverError(err.message);
  }
};

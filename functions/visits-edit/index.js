'use strict';

const { GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { ok, badRequest, forbidden, notFound, serverError } = require('../../shared/response');
const { readVisitFields, resolveDishRatings } = require('../../shared/visits');
const { recomputeScores } = require('../../shared/rollups');

/**
 * Edit an owned visit. Fields present in the body replace the stored ones;
 * restaurantId can't change. Recomputes scores for the restaurant and every
 * dish in the old or new dishRatings.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { visitId } = body;
    if (typeof visitId !== 'string' || !visitId) return badRequest('visitId is required');
    const fields = readVisitFields(body, { partial: true });

    const { Item: existing } = await docClient.send(new GetCommand({
      TableName: process.env.VISITS_TABLE_NAME,
      Key: { visitId },
    }));
    if (!existing) return notFound('Visit not found');
    if (existing.userId !== userId) return forbidden('Only the visit owner can edit it');
    if (body.restaurantId !== undefined && body.restaurantId !== existing.restaurantId) {
      return badRequest('restaurantId cannot be changed');
    }

    const visit = { ...existing, ...fields, updatedAt: new Date().toISOString() };
    if (fields.dishRatings) {
      visit.dishRatings = await resolveDishRatings(existing.restaurantId, fields.dishRatings, userId);
    }
    await docClient.send(new PutCommand({ TableName: process.env.VISITS_TABLE_NAME, Item: visit }));

    // The visit is saved either way, and the next write to this restaurant
    // re-derives everything, so a failed recompute shouldn't fail the request.
    try {
      await recomputeScores({
        userId,
        restaurantId: existing.restaurantId,
        dishIds: [...(existing.dishRatings || []), ...visit.dishRatings].map((d) => d.dishId),
        written: visit,
      });
    } catch (err) {
      console.error('visits-edit: score recompute failed', err);
    }

    return ok({ visit });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(err.message);
    console.error('visits-edit error:', err);
    return serverError(err.message);
  }
};

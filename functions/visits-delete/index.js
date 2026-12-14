'use strict';

const { GetCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { ok, badRequest, forbidden, notFound, serverError } = require('../../shared/response');
const { recomputeScores } = require('../../shared/rollups');

exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { visitId } = body;
    if (typeof visitId !== 'string' || !visitId) return badRequest('visitId is required');

    const { Item: visit } = await docClient.send(new GetCommand({
      TableName: process.env.VISITS_TABLE_NAME,
      Key: { visitId },
    }));
    if (!visit) return notFound('Visit not found');
    if (visit.userId !== userId) return forbidden('Only the visit owner can delete it');

    await docClient.send(new DeleteCommand({ TableName: process.env.VISITS_TABLE_NAME, Key: { visitId } }));

    // The delete stands either way, and the next write to this restaurant
    // re-derives everything, so a failed recompute shouldn't fail the request.
    try {
      await recomputeScores({
        userId,
        restaurantId: visit.restaurantId,
        dishIds: (visit.dishRatings || []).map((d) => d.dishId),
        deletedId: visitId,
      });
    } catch (err) {
      console.error('visits-delete: score recompute failed', err);
    }

    return ok({ ok: true });
  } catch (err) {
    console.error('visits-delete error:', err);
    return serverError(err.message);
  }
};

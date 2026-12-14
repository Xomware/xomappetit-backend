'use strict';

const { PutCommand } = require('@aws-sdk/lib-dynamodb');
const { v4: uuidv4 } = require('uuid');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { created, badRequest, serverError } = require('../../shared/response');
const { encode, validLatLng } = require('../../shared/geohash');
const { nameKey } = require('../../shared/names');

const MAX_NAME = 200;
const MAX_FIELD = 300;

const optionalText = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX_FIELD) : null);

/** Add a restaurant the Overture data doesn't have (source `user`). */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > MAX_NAME) return badRequest(`name must be 1-${MAX_NAME} characters`);
    if (!nameKey(name)) return badRequest('name must contain letters or numbers');
    const { lat, lng } = body;
    if (!validLatLng(lat, lng)) return badRequest('lat and lng must be valid coordinates');

    const now = new Date().toISOString();
    const restaurant = {
      restaurantId: `u_${uuidv4()}`,
      name,
      nameKey: nameKey(name),
      category: optionalText(body.category),
      address: optionalText(body.address),
      city: null,
      region: null,
      postcode: null,
      website: null,
      phone: null,
      lat,
      lng,
      gh5: encode(lat, lng, 5),
      source: 'user',
      createdByUserId: userId,
      createdAt: now,
      updatedAt: now,
    };

    await docClient.send(new PutCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Item: restaurant,
    }));

    return created({ restaurant });
  } catch (err) {
    console.error('restaurants-add error:', err);
    return serverError(err.message);
  }
};

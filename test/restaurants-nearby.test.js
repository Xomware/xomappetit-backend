'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { S3Client } = require('@aws-sdk/client-s3');
const { docClient } = require('../shared/dynamo');
const { encode } = require('../shared/geohash');
const { install } = require('./helpers/fake-dynamo');

process.env.TILES_BUCKET = 'tiles';
// No cell has a tile, so only latest.json and the index are read.
const objects = { 'tiles/latest.json': { release: 'r1' }, 'tiles/r1/index.json': [] };
S3Client.prototype.send = async (cmd) => {
  if (!(cmd.input.Key in objects)) throw new Error(`unexpected S3 read ${cmd.input.Key}`);
  return { Body: { transformToString: async () => JSON.stringify(objects[cmd.input.Key]) } };
};

const HERE = { lat: 39.7392, lng: -104.9903 };
const MILE_DEG = 1 / 69;
const call = async (body) => {
  const res = await require('../functions/restaurants-nearby/index.js').handler({
    body: JSON.stringify(body),
    requestContext: { authorizer: { claims: { sub: 'me' } } },
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
};

beforeEach(() => {
  const data = install(docClient);
  const place = (restaurantId, miNorth) => {
    const lat = HERE.lat + miNorth * MILE_DEG;
    data.restaurants.set(restaurantId, {
      restaurantId, name: restaurantId, nameKey: restaurantId.replace(/-/g, ' '), lat, lng: HERE.lng,
      gh5: encode(lat, HERE.lng, 5), source: 'user',
    });
  };
  place('cafe-1mi', 1);
  place('cafe-6mi', 6);
  place('cafe-20mi', 20);
  place('cafe-40mi', 40);
});

const ids = (body) => body.restaurants.map((r) => r.restaurantId);

test('restaurants-nearby: defaults to 3 mi and widens to 10 and 25', async () => {
  assert.deepEqual(ids((await call(HERE)).body), ['cafe-1mi']);
  assert.equal((await call(HERE)).body.radiusMi, 3);
  assert.deepEqual(ids((await call({ ...HERE, radiusMi: 10 })).body), ['cafe-1mi', 'cafe-6mi']);
  assert.deepEqual(ids((await call({ ...HERE, radiusMi: 25 })).body), ['cafe-1mi', 'cafe-6mi', 'cafe-20mi']);
});

test('restaurants-nearby: name filter applies within the radius', async () => {
  const { body } = await call({ ...HERE, radiusMi: 25, q: 'Cafe 20mi' });
  assert.deepEqual(ids(body), ['cafe-20mi']);
});

test('restaurants-nearby: rejects radii other than 3, 10 and 25', async () => {
  for (const radiusMi of [5, 100, '10']) {
    assert.equal((await call({ ...HERE, radiusMi })).status, 400, String(radiusMi));
  }
});

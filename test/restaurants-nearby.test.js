'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { S3Client } = require('@aws-sdk/client-s3');
const { docClient } = require('../shared/dynamo');
const { encode } = require('../shared/geohash');
const { install } = require('./helpers/fake-dynamo');

process.env.TILES_BUCKET = 'tiles';
const HERE = { lat: 39.7392, lng: -104.9903 };
const CHARLOTTE = { lat: 35.2271, lng: -80.8431 };
// No cell has a tile, so only latest.json, the index and the city index are read.
const objects = {
  'tiles/latest.json': { release: 'r1', cities: 'cities.json' },
  'tiles/r1/index.json': [],
  'tiles/r1/cities.json': {
    denver: [HERE.lat, HERE.lng, 'Denver, CO'],
    'denver co': [HERE.lat, HERE.lng, 'Denver, CO'],
    grace: [42.58, -111.73, 'Grace, ID'],
  },
};
S3Client.prototype.send = async (cmd) => {
  if (!(cmd.input.Key in objects)) throw new Error(`unexpected S3 read ${cmd.input.Key}`);
  return { Body: { transformToString: async () => JSON.stringify(objects[cmd.input.Key]) } };
};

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
  place('guard-and-grace', 0.5);
});

const ids = (body) => body.restaurants.map((r) => r.restaurantId);

test('restaurants-nearby: defaults to 3 mi and widens to 10 and 25', async () => {
  assert.deepEqual(ids((await call(HERE)).body), ['guard-and-grace', 'cafe-1mi']);
  assert.equal((await call(HERE)).body.radiusMi, 3);
  assert.deepEqual(ids((await call({ ...HERE, radiusMi: 10, q: 'cafe' })).body), ['cafe-1mi', 'cafe-6mi']);
  assert.deepEqual(ids((await call({ ...HERE, radiusMi: 25, q: 'cafe' })).body), ['cafe-1mi', 'cafe-6mi', 'cafe-20mi']);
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

test('restaurants-nearby: a trailing city searches that city when nothing matches nearby', async () => {
  for (const q of ['Guard and Grace Denver', 'guard and grace denver co']) {
    const { body } = await call({ ...CHARLOTTE, q });
    assert.deepEqual(ids(body), ['guard-and-grace'], q);
    assert.deepEqual(body.center, { lat: HERE.lat, lng: HERE.lng, label: 'Denver, CO' });
    assert.equal(body.radiusMi, 10);
  }
});

test('restaurants-nearby: a near match wins over the city, and a city with no match is ignored', async () => {
  const near = await call({ ...HERE, q: 'guard and grace' });
  assert.deepEqual(ids(near.body), ['guard-and-grace']);
  assert.equal(near.body.center, null);

  // "grace" is a city in the index, but Grace, ID has no "guard and".
  const miss = await call({ ...CHARLOTTE, q: 'guard and grace' });
  assert.deepEqual(ids(miss.body), []);
  assert.equal(miss.body.center, null);
  assert.equal(miss.body.radiusMi, 3);
});

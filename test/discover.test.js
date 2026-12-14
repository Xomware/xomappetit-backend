'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { S3Client } = require('@aws-sdk/client-s3');
const { docClient } = require('../shared/dynamo');
const { encode, cellsAround } = require('../shared/geohash');
const { install } = require('./helpers/fake-dynamo');

process.env.TILES_BUCKET = 'tiles';
// Every cell is already current, so only latest.json and the index are read.
const objects = { 'tiles/latest.json': { release: 'r1' }, 'tiles/r1/index.json': [] };
S3Client.prototype.send = async (cmd) => {
  if (!(cmd.input.Key in objects)) throw new Error(`unexpected S3 read ${cmd.input.Key}`);
  return { Body: { transformToString: async () => JSON.stringify(objects[cmd.input.Key]) } };
};

const HERE = { lat: 35.2271, lng: -80.8431 };
const call = async (fn, userId, body) => {
  const res = await require(`../functions/${fn}/index.js`).handler({
    body: JSON.stringify(body),
    requestContext: { authorizer: { claims: { sub: userId } } },
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
};

let data;
beforeEach(() => {
  data = install(docClient);
  for (const gh5 of cellsAround(HERE.lat, HERE.lng)) data.cells.set(gh5, { gh5, release: 'r1', count: 0 });
  const place = (restaurantId, lat, lng) => data.restaurants.set(restaurantId, {
    restaurantId, name: restaurantId, nameKey: restaurantId, lat, lng, gh5: encode(lat, lng, 5), source: 'user',
  });
  place('near', 35.2275, -80.8435);
  place('good', 35.23, -80.85);
  place('far', 40.7, -74.0); // outside the cells
  for (const [a, b] of [['me', 'f1'], ['f1', 'me'], ['me', 'f2'], ['f2', 'me']]) {
    data.friendships.set(`${a}|${b}`, { userId: a, friendUserId: b, status: 'accepted' });
  }
});

const rate = (userId, restaurantId, food, privacy = 'public') =>
  call('visits-log', userId, { restaurantId, privacy, ratings: { food } });

test('discover-nearby everyone: only >= 3 raters, ranked by bayes, nothing outside the cells', async () => {
  for (const u of ['a', 'b', 'c']) await rate(u, 'near', 6);
  for (const u of ['a', 'b', 'c', 'd']) await rate(u, 'good', 9);
  for (const u of ['a', 'b', 'c']) await rate(u, 'far', 10);
  await rate('a', 'near', 6, 'private');
  await rate('x', 'good', 9, 'private');

  const { status, body } = await call('discover-nearby', 'me', { ...HERE, scope: 'everyone' });
  assert.equal(status, 200);
  assert.deepEqual(body.restaurants.map((r) => r.restaurant.restaurantId), ['good', 'near']);
  assert.equal(body.restaurants[0].score.raters, 5);
  assert.ok(body.restaurants[0].distanceM > 0);
  assert.ok(body.recentVisits.every((v) => v.privacy === 'public'));
  assert.equal(body.recentVisits.length, 7);
});

test('discover-nearby friends: a visible friend visit lists the place, with no rater count', async () => {
  await rate('f1', 'near', 8, 'friends');
  await rate('f2', 'near', 6, 'private');
  await rate('stranger', 'good', 10);

  const { body } = await call('discover-nearby', 'me', { ...HERE, scope: 'friends' });
  assert.deepEqual(body.restaurants.map((r) => r.restaurant.restaurantId), ['near']);
  assert.deepEqual(body.restaurants[0].score, { mean: null, raters: 0 });
  assert.deepEqual(body.recentVisits.map((v) => v.userId), ['f1']);
});

test('discover-nearby friends: one friend\'s private visit does not list the place', async () => {
  await rate('f1', 'near', 8, 'private');

  const { body } = await call('discover-nearby', 'me', { ...HERE, scope: 'friends' });
  assert.deepEqual(body.restaurants, []);
  assert.deepEqual(body.recentVisits, []);
});

test('discover-nearby friends: 3 friend raters are scored even if every visit is private', async () => {
  data.friendships.set('me|f3', { userId: 'me', friendUserId: 'f3', status: 'accepted' });
  for (const [u, food] of [['f1', 9], ['f2', 7], ['f3', 8]]) await rate(u, 'good', food, 'private');

  const { body } = await call('discover-nearby', 'me', { ...HERE, scope: 'friends' });
  assert.deepEqual(body.restaurants.map((r) => r.restaurant.restaurantId), ['good']);
  assert.equal(body.restaurants[0].score.mean, 8);
  assert.equal(body.restaurants[0].score.raters, 3);
  assert.ok(body.restaurants[0].score.bayes);
  assert.deepEqual(body.recentVisits, []);
});

test('discover-nearby: validates scope and coordinates', async () => {
  assert.equal((await call('discover-nearby', 'me', { ...HERE, scope: 'all' })).status, 400);
  assert.equal((await call('discover-nearby', 'me', { lat: 'x', lng: 0, scope: 'friends' })).status, 400);
});

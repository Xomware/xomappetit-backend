'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { docClient } = require('../shared/dynamo');
const { encode } = require('../shared/geohash');
const { install } = require('./helpers/fake-dynamo');

const call = async (fn, userId, body) => {
  const res = await require(`../functions/${fn}/index.js`).handler({
    body: JSON.stringify(body),
    requestContext: { authorizer: { claims: { sub: userId } } },
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
};

const HERE = { lat: 35.2271, lng: -80.8431 };

let data;
beforeEach(() => {
  data = install(docClient);
  const place = (restaurantId, lat, lng) => data.restaurants.set(restaurantId, {
    restaurantId, name: restaurantId, nameKey: restaurantId, lat, lng, gh5: encode(lat, lng, 5),
  });
  place('sushi', 35.2275, -80.8435);
  place('ramen', 35.23, -80.85);
  place('nyc', 40.7, -74.0);
  for (const f of ['f1', 'f2', 'f3']) {
    for (const [a, b] of [['me', f], [f, 'me']]) {
      data.friendships.set(`${a}|${b}`, { userId: a, friendUserId: b, status: 'accepted' });
    }
  }
});

const create = (memberIds = ['f1', 'f2'], name = 'sushi crew') => call('groups-create', 'me', { name, memberIds });
const rate = (userId, restaurantId, food, privacy = 'public', dishRatings = []) =>
  call('visits-log', userId, { restaurantId, privacy, ratings: { food }, dishRatings });

test('groups-create: owner plus friends, membership rows for each', async () => {
  const res = await create(['f1', 'f2', 'f1', 'me']);
  assert.equal(res.status, 201);
  const { group } = res.body;
  assert.equal(group.name, 'sushi crew');
  assert.equal(group.ownerId, 'me');
  assert.deepEqual(group.memberIds, ['me', 'f1', 'f2']);
  for (const u of group.memberIds) assert.ok(data['group-members'].has(`${u}|${group.groupId}`));
});

test('groups-create: rejects strangers, blocks, bad names and oversize groups', async () => {
  assert.equal((await create(['stranger'])).status, 400);
  data.blocks.set('f1|me', { userId: 'f1', blockedUserId: 'me' });
  assert.equal((await create(['f1'])).status, 400);
  assert.equal((await create([], '  ')).status, 400);
  assert.equal((await create([], 'x'.repeat(61))).status, 400);
  assert.equal((await create('f2')).status, 400);
  assert.equal((await create(Array.from({ length: 50 }, (_, i) => `u${i}`))).status, 400);
  assert.equal(data.groups.size, 0);
});

test('groups-list: groups the caller is in, with member counts', async () => {
  const { group } = (await create()).body;
  await call('groups-create', 'f3', { name: 'other', memberIds: ['me'] });
  await call('groups-create', 'f3', { name: 'not mine', memberIds: [] });

  const mine = (await call('groups-list', 'me', {})).body.groups;
  assert.deepEqual(mine.map((g) => [g.name, g.memberCount]), [['other', 2], ['sushi crew', 3]]);
  assert.deepEqual(Object.keys(mine[1]).sort(), ['groupId', 'memberCount', 'name', 'ownerId']);
  assert.equal(mine[1].groupId, group.groupId);
  assert.deepEqual((await call('groups-list', 'f1', {})).body.groups.map((g) => g.name), ['sushi crew']);
});

test('groups-get: members only; ranked at 3 member raters with private visits counted but hidden', async () => {
  const { group } = (await create(['f1', 'f2', 'f3'])).body;
  for (const [u, food] of [['me', 9], ['f1', 9], ['f2', 8]]) await rate(u, 'sushi', food, 'public', [{ name: 'Toro', score: 10 }]);
  for (const [u, food] of [['f1', 7], ['f2', 7], ['f3', 7]]) await rate(u, 'ramen', food, u === 'f3' ? 'private' : 'friends');
  for (const u of ['f1', 'f2']) await rate(u, 'nyc', 10);
  for (const u of ['x', 'y', 'z']) await rate(u, 'nyc', 10); // non-members don't count

  assert.equal((await call('groups-get', 'stranger', { groupId: group.groupId })).status, 404);
  assert.equal((await call('groups-get', 'me', { groupId: 'nope' })).status, 404);

  const { status, body } = await call('groups-get', 'me', { groupId: group.groupId });
  assert.equal(status, 200);
  assert.deepEqual(body.members, ['me', 'f1', 'f2', 'f3']);
  assert.deepEqual(body.restaurants.map((r) => r.restaurant.restaurantId), ['sushi', 'ramen']);
  assert.equal(body.restaurants[0].score.raters, 3);
  assert.ok(body.restaurants[0].score.bayes);
  assert.equal(body.restaurants[0].distanceM, undefined);
  assert.equal(body.dishes.length, 1);
  assert.equal(body.dishes[0].dish.name, 'Toro');
  assert.equal(body.dishes[0].restaurant.restaurantId, 'sushi');
  assert.equal(body.dishes[0].score.mean, 10);
  assert.equal(body.recentVisits.some((v) => v.userId === 'f3'), false);
  assert.equal(body.recentVisits.some((v) => v.userId === 'x'), false);
  assert.ok(body.recentVisits.every((v) => v.restaurant));

  // f1 isn't friends with f3, so f1 sees only the public and own visits.
  const f1 = (await call('groups-get', 'f1', { groupId: group.groupId })).body;
  assert.ok(f1.recentVisits.every((v) => v.userId === 'f1' || v.privacy === 'public'));
});

test('groups-get: lat/lng limits restaurants to nearby cells and adds distance', async () => {
  const { group } = (await create(['f1', 'f2'])).body;
  for (const u of ['me', 'f1', 'f2']) {
    await rate(u, 'nyc', 10);
    await rate(u, 'sushi', 6);
  }
  const { body } = await call('groups-get', 'me', { groupId: group.groupId, ...HERE });
  assert.deepEqual(body.restaurants.map((r) => r.restaurant.restaurantId), ['sushi']);
  assert.ok(body.restaurants[0].distanceM > 0);
  assert.equal((await call('groups-get', 'me', { groupId: group.groupId, lat: 91, lng: 0 })).status, 400);
});

test('groups-edit: owner renames, adds friends, removes members', async () => {
  const { group } = (await create(['f1'])).body;
  assert.equal((await call('groups-edit', 'f1', { groupId: group.groupId, name: 'x' })).status, 403);
  assert.equal((await call('groups-edit', 'me', { groupId: group.groupId, addIds: ['stranger'] })).status, 400);
  assert.equal((await call('groups-edit', 'me', { groupId: group.groupId, removeIds: ['me'] })).status, 400);

  const res = await call('groups-edit', 'me', { groupId: group.groupId, name: 'ramen crew', addIds: ['f2', 'f3'], removeIds: ['f1'] });
  assert.equal(res.status, 200);
  assert.equal(res.body.group.name, 'ramen crew');
  assert.deepEqual(res.body.group.memberIds, ['me', 'f2', 'f3']);
  assert.equal(data['group-members'].has(`f1|${group.groupId}`), false);
  assert.ok(data['group-members'].has(`f3|${group.groupId}`));
  assert.equal((await call('groups-get', 'f1', { groupId: group.groupId })).status, 404);
});

test('groups-edit: 409 when the group changed underneath', async () => {
  const { group } = (await create(['f1'])).body;
  const send = docClient.send;
  docClient.send = async (cmd) => {
    const out = await send(cmd);
    // Someone else writes between this edit's read and its write.
    if (cmd.constructor.name === 'GetCommand' && cmd.input.TableName === 'groups') {
      data.groups.get(group.groupId).version += 1;
    }
    return out;
  };
  const res = await call('groups-edit', 'me', { groupId: group.groupId, name: 'late' });
  docClient.send = send;
  assert.equal(res.status, 409);
  assert.equal(data.groups.get(group.groupId).name, 'sushi crew');
});

test('groups-leave: member leaves; owner leaving deletes the group', async () => {
  const { group } = (await create()).body;
  assert.equal((await call('groups-leave', 'stranger', { groupId: group.groupId })).status, 404);

  assert.deepEqual((await call('groups-leave', 'f1', { groupId: group.groupId })).body, { ok: true });
  assert.deepEqual(data.groups.get(group.groupId).memberIds, ['me', 'f2']);
  assert.equal(data['group-members'].has(`f1|${group.groupId}`), false);

  await call('groups-leave', 'me', { groupId: group.groupId });
  assert.equal(data.groups.size, 0);
  assert.equal(data['group-members'].size, 0);
});

test('groups-delete: owner only', async () => {
  const { group } = (await create()).body;
  assert.equal((await call('groups-delete', 'f1', { groupId: group.groupId })).status, 403);
  assert.equal((await call('groups-delete', 'stranger', { groupId: group.groupId })).status, 404);
  assert.deepEqual((await call('groups-delete', 'me', { groupId: group.groupId })).body, { ok: true });
  assert.equal(data.groups.size, 0);
  assert.equal(data['group-members'].size, 0);
});

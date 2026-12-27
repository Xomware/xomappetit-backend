'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { docClient } = require('../shared/dynamo');
const { install } = require('./helpers/fake-dynamo');
const menuStatus = require('../shared/menu-status');

const call = async (fn, userId, body) => {
  const res = await require(`../functions/${fn}/index.js`).handler({
    body: JSON.stringify(body),
    requestContext: { authorizer: { claims: { sub: userId } } },
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
};

let data;
let invoked;
beforeEach(() => {
  invoked = [];
  menuStatus.lambda.send = async (cmd) => { invoked.push(cmd.input); };
  data = install(docClient);
  data.restaurants.set('r1', { restaurantId: 'r1', name: 'Pho Real', nameKey: 'pho real', lat: 35.2, lng: -80.8, gh5: 'dnq82' });
  for (const [a, b] of [['me', 'f1'], ['f1', 'me']]) {
    data.friendships.set(`${a}|${b}`, { userId: a, friendUserId: b, status: 'accepted' });
  }
});

const log = (userId, extra = {}) => call('visits-log', userId, {
  restaurantId: 'r1', privacy: 'public', ratings: { food: 8, service: 6 }, dishRatings: [{ name: 'Pho Ga', score: 9 }], ...extra,
});

test('visits-log: creates the visit, the dish by name, and my score', async () => {
  const res = await log('me', { notes: 'great broth' });
  assert.equal(res.status, 201);
  const { visit } = res.body;
  assert.equal(visit.overall, 7);
  assert.match(visit.dishRatings[0].dishId, /^d_/);
  assert.equal(visit.dishRatings[0].name, 'Pho Ga');

  const get = await call('restaurants-get', 'me', { restaurantId: 'r1' });
  assert.equal(get.status, 200);
  assert.deepEqual(get.body.scores.me, { mean: 7, raters: 1 });
  assert.deepEqual(get.body.scores.everyone, { mean: null, raters: 0 });
  assert.equal(get.body.scores.axes.me.food, 8);
  assert.equal(get.body.dishes.length, 1);
  assert.deepEqual(get.body.dishes[0].me, { mean: 9, raters: 1 });
  assert.equal(get.body.myVisits.length, 1);
});

test('visits-log: validation and missing restaurant', async () => {
  assert.equal((await log('me', { ratings: { food: 11 } })).status, 400);
  assert.equal((await log('me', { privacy: 'secret' })).status, 400);
  assert.equal((await log('me', { dishRatings: [{ dishId: 'd_nope', score: 5 }] })).status, 400);
  assert.equal((await log('me', { restaurantId: 'missing' })).status, 404);
});

test('restaurants-get: scores appear at 3 raters; visits filtered by privacy', async () => {
  await log('me', { privacy: 'private' });
  await log('f1', { privacy: 'friends', ratings: { food: 10 } });
  await log('x', { privacy: 'private', ratings: { food: 4 } });
  await log('y', { privacy: 'public', ratings: { food: 6 } });

  const { body } = await call('restaurants-get', 'me', { restaurantId: 'r1' });
  assert.deepEqual(body.scores.everyone.raters, 4);
  assert.equal(body.scores.everyone.mean, 6.75); // 7, 10, 4, 6
  assert.ok(body.scores.everyone.bayes);
  // One friend rater: no mean, and no count saying a friend went.
  assert.deepEqual(body.scores.friends, { mean: null, raters: 0 });
  assert.deepEqual(body.visibleVisits.map((v) => v.userId).sort(), ['f1', 'y']);
  assert.equal(body.dishes[0].everyone.raters, 4);
});

test('visits-edit / visits-delete: owner only, scores follow', async () => {
  const { visit } = (await log('me')).body;
  assert.equal((await call('visits-edit', 'other', { visitId: visit.visitId, notes: 'x' })).status, 403);

  const edited = await call('visits-edit', 'me', { visitId: visit.visitId, ratings: { food: 10 }, dishRatings: [] });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.visit.overall, 10);
  assert.equal(edited.body.visit.privacy, 'public');
  assert.equal(data['user-scores'].get('me|R#r1').mean, 10);
  assert.equal(data['user-scores'].has(`me|D#${visit.dishRatings[0].dishId}`), false);

  assert.equal((await call('visits-delete', 'other', { visitId: visit.visitId })).status, 403);
  const del = await call('visits-delete', 'me', { visitId: visit.visitId });
  assert.deepEqual(del.body, { ok: true });
  assert.equal(data['user-scores'].has('me|R#r1'), false);
  assert.equal(data.scores.has('R#r1'), false);
});

test('visits-list: own visits all, others by privacy and friendship', async () => {
  await log('f1', { privacy: 'friends' });
  await log('f1', { privacy: 'private' });
  await log('f1', { privacy: 'public' });

  const own = await call('visits-list', 'f1', {});
  assert.equal(own.body.visits.length, 3);
  assert.equal(own.body.visits[0].restaurant.name, 'Pho Real');
  assert.equal((await call('visits-list', 'me', { userId: 'f1' })).body.visits.length, 2);
  assert.equal((await call('visits-list', 'stranger', { userId: 'f1' })).body.visits.length, 1);

  data.blocks.set('f1|stranger', { userId: 'f1', blockedUserId: 'stranger' });
  assert.equal((await call('visits-list', 'stranger', { userId: 'f1' })).body.visits.length, 0);
});

test('restaurants-mine: rated places by my mean', async () => {
  data.restaurants.set('r2', { restaurantId: 'r2', name: 'Taco Spot', nameKey: 'taco spot' });
  await log('me');
  await call('visits-log', 'me', { restaurantId: 'r2', privacy: 'public', ratings: { food: 9 } });
  await call('visits-log', 'me', { restaurantId: 'r2', privacy: 'public', ratings: { food: 10 } });

  const { body } = await call('restaurants-mine', 'me', {});
  assert.deepEqual(body.restaurants.map((r) => [r.restaurant.restaurantId, r.me.mean, r.visitCount]), [
    ['r2', 9.5, 2],
    ['r1', 7, 1],
  ]);
});

test('dishes-add: dedupes by name, batch or single', async () => {
  const one = await call('dishes-add', 'me', { restaurantId: 'r1', name: 'Bánh Mì', price: 9 });
  assert.equal(one.status, 200);
  const batch = await call('dishes-add', 'me', { restaurantId: 'r1', names: ['banh mi', 'Spring Rolls', 'BANH-MI'] });
  assert.equal(batch.body.dishes.length, 2);
  assert.equal(batch.body.dishes[0].dishId, one.body.dishes[0].dishId);
  assert.equal(batch.body.dishes[0].price, 9);
  assert.equal((await call('dishes-add', 'me', { restaurantId: 'r1', names: ['!!!'] })).status, 400);
  assert.equal((await call('dishes-add', 'me', { restaurantId: 'nope', name: 'x' })).status, 404);
});

test('restaurants-get: searches for the menu only when asked, one search at a time', async () => {
  process.env.MENUS_FIND_FUNCTION_NAME = 'xomappetit-menus-find';
  const view = await call('restaurants-get', 'me', { restaurantId: 'r1' });
  assert.equal(view.body.restaurant.menu, undefined);
  assert.equal(invoked.length, 0);

  const first = await call('restaurants-get', 'me', { restaurantId: 'r1', findMenu: true });
  assert.equal(first.body.restaurant.menu.status, 'finding');
  assert.deepEqual(invoked, [{
    FunctionName: 'xomappetit-menus-find',
    InvocationType: 'Event',
    Payload: JSON.stringify({ restaurantId: 'r1' }),
  }]);

  await call('restaurants-get', 'f1', { restaurantId: 'r1', findMenu: true });
  assert.equal(invoked.length, 1);

  const ago = (ms) => new Date(Date.now() - ms).toISOString();
  const cases = [
    [{ status: 'found', checkedAt: ago(400 * 24 * 60 * 60 * 1000), sourceUrl: 'https://x.example' }, false],
    [{ status: 'none', checkedAt: ago(1000) }, true],
    [{ status: 'failed', checkedAt: ago(1000) }, true],
    [{ status: 'finding', checkedAt: ago(60 * 1000) }, false],
    [{ status: 'finding', checkedAt: ago(10 * 60 * 1000) }, true],
  ];
  for (const [menu, searches] of cases) {
    invoked = [];
    data.restaurants.get('r1').menu = menu;
    const { body } = await call('restaurants-get', 'me', { restaurantId: 'r1', findMenu: true });
    assert.equal(invoked.length, searches ? 1 : 0, JSON.stringify(menu));
    assert.equal(body.restaurant.menu.status, searches ? 'finding' : menu.status);
  }
});

test('restaurants-get: a lost claim race reports finding without invoking', async () => {
  const stale = { status: 'failed', checkedAt: new Date(0).toISOString() };
  data.restaurants.get('r1').menu = stale;
  const realSend = docClient.send;
  // Another view claims the search between this view's read and its claim.
  docClient.send = async (cmd) => {
    if (cmd.constructor.name === 'UpdateCommand') data.restaurants.get('r1').menu = { status: 'finding', checkedAt: new Date().toISOString() };
    return realSend(cmd);
  };
  const { body } = await call('restaurants-get', 'me', { restaurantId: 'r1', findMenu: true });
  assert.equal(body.restaurant.menu.status, 'finding');
  assert.equal(invoked.length, 0);
});

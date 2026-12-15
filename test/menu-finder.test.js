'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { docClient } = require('../shared/dynamo');
const { install } = require('./helpers/fake-dynamo');
const { dishIdFor } = require('../shared/names');

// Each Messages API request takes the next queued answer.
let answers;
let requests;
const realFetch = global.fetch;
beforeEach(() => {
  answers = [];
  requests = [];
  process.env.ANTHROPIC_API_KEY = 'test-key';
  global.fetch = async (url, init) => {
    requests.push(JSON.parse(init.body));
    const next = answers.shift();
    if (next.status) return new Response('overloaded', { status: next.status });
    return Response.json({
      content: next.content || [{ type: 'text', text: JSON.stringify(next.json) }],
      stop_reason: next.stop || 'end_turn',
    });
  };
});
afterEach(() => { global.fetch = realFetch; });

let data;
beforeEach(() => {
  data = install(docClient);
  data.restaurants.set('r1', { restaurantId: 'r1', name: 'Thai Thai', city: 'Charlotte', region: 'NC' });
  const padThai = dishIdFor('r1', 'pad thai');
  data.dishes.set(padThai, { dishId: padThai, restaurantId: 'r1', name: 'Pad Thai', nameKey: 'pad thai' });
});

const run = () => require('../functions/menus-find/index.js').handler({ restaurantId: 'r1' });
const menu = () => data.restaurants.get('r1').menu;
const dishNames = () => [...data.dishes.values()].map((d) => d.name).sort();
const found = (sourceUrl, dishes) => ({ json: { sourceUrl, dishes } });
const none = { json: { sourceUrl: null, dishes: [] } };

test('menus-find: saves what the cheap model finds and marks the menu found', async () => {
  answers.push(found('https://order.toasttab.com/online/thai-thai', [
    { name: 'Pad Thai', price: 14 },
    { name: 'Crab Rangoon', description: 'Crispy wontons', price: 8 },
  ]));
  await run();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'claude-haiku-5-5');
  assert.deepEqual(requests[0].tools.map((t) => t.name), ['web_search', 'web_fetch']);
  assert.match(requests[0].messages[0].content, /Thai Thai/);
  assert.deepEqual(dishNames(), ['Crab Rangoon', 'Pad Thai']);
  const rangoon = [...data.dishes.values()].find((d) => d.name === 'Crab Rangoon');
  assert.equal(rangoon.price, 8);
  assert.equal(rangoon.createdByUserId, 'menu-finder');
  assert.equal(menu().status, 'found');
  assert.equal(menu().sourceUrl, 'https://order.toasttab.com/online/thai-thai');
  assert.equal(menu().dishCount, 2);
  assert.ok(menu().checkedAt);
});

test('menus-find: continues a paused turn with the assistant content', async () => {
  const paused = [{ type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: { query: 'thai thai menu' } }];
  answers.push({ stop: 'pause_turn', content: paused }, found('https://thaithai.example/menu', [{ name: 'Larb' }]));
  await run();

  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages[1], { role: 'assistant', content: paused });
  assert.equal(menu().status, 'found');
});

test('menus-find: falls back to Sonnet, and records none when neither finds a menu', async () => {
  answers.push(none, found('https://thaithai.example/menu', [{ name: 'Larb' }]));
  await run();
  assert.deepEqual(requests.map((r) => r.model), ['claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.equal(menu().status, 'found');

  requests = [];
  answers.push({ content: [{ type: 'text', text: 'I could not find a menu.' }] }, none);
  await run();
  assert.equal(requests.length, 2);
  assert.equal(menu().status, 'none');
});

test('menus-find: a menu without a source URL counts as none', async () => {
  answers.push(found(null, [{ name: 'Larb' }]), found('not a url', [{ name: 'Larb' }]));
  await run();
  assert.equal(menu().status, 'none');
  assert.deepEqual(dishNames(), ['Pad Thai']);
});

test('menus-find: drops delivery-app prices', async () => {
  answers.push(found('https://www.doordash.com/store/thai-thai-123', [{ name: 'Larb', price: 16.5 }]));
  await run();
  const larb = [...data.dishes.values()].find((d) => d.name === 'Larb');
  assert.equal(larb.price, undefined);
});

test('menus-find: an API error marks the menu failed instead of throwing', async () => {
  answers.push({ status: 529 });
  await run();
  assert.equal(menu().status, 'failed');
  assert.match(menu().error, /529/);
});

test('menus-find: an unknown restaurant does nothing', async () => {
  await require('../functions/menus-find/index.js').handler({ restaurantId: 'nope' });
  assert.equal(requests.length, 0);
});

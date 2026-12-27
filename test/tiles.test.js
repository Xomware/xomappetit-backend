'use strict';

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { S3Client } = require('@aws-sdk/client-s3');
const { docClient } = require('../shared/dynamo');
const { restaurantsInCells, toRestaurant, splitCity } = require('../shared/tiles');

process.env.TILES_BUCKET = 'tiles';
process.env.CELLS_TABLE_NAME = 'cells';
process.env.RESTAURANTS_TABLE_NAME = 'restaurants';

// In-memory stand-ins for the two tables and the bucket. The gh5-index query
// deliberately ignores rows written during the test, mimicking GSI lag.
let tables;
let objects;
let s3Gets;

beforeEach(() => {
  tables = { cells: new Map(), restaurants: new Map() };
  objects = {
    'tiles/latest.json': { release: 'r2' },
    'tiles/r2/index.json': ['dnq82'],
    'tiles/r2/dnq82.json': [
      { id: 'a', name: 'Café Uno', category: 'cafe', lat: 35.2271, lng: -80.8431 },
    ],
  };
  s3Gets = [];
});

S3Client.prototype.send = async (cmd) => {
  const key = cmd.input.Key;
  s3Gets.push(key);
  if (!(key in objects)) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
  return { Body: { transformToString: async () => JSON.stringify(objects[key]) } };
};

let gsiSnapshot = [];
docClient.send = async (cmd) => {
  const name = cmd.constructor.name;
  const input = cmd.input;
  if (name === 'BatchGetCommand') {
    const [[table, { Keys }]] = Object.entries(input.RequestItems);
    return { Responses: { [table]: Keys.map((k) => tables[table].get(k.gh5)).filter(Boolean) } };
  }
  if (name === 'BatchWriteCommand') {
    for (const [table, reqs] of Object.entries(input.RequestItems)) {
      for (const { PutRequest } of reqs) tables[table].set(PutRequest.Item.restaurantId, PutRequest.Item);
    }
    return {};
  }
  if (name === 'PutCommand') {
    tables[input.TableName].set(input.Item.gh5, input.Item);
    return {};
  }
  if (name === 'QueryCommand') {
    const gh5 = input.ExpressionAttributeValues[':g'];
    return { Items: gsiSnapshot.filter((r) => r.gh5 === gh5) };
  }
  throw new Error(`unexpected ${name}`);
};

test('toRestaurant: maps a tile row to a restaurants item', () => {
  const r = toRestaurant({ id: 'x1', name: 'Crème Bar', lat: 1, lng: 2 }, 'abcde', 'r2', 'now');
  assert.equal(r.restaurantId, 'ov_x1');
  assert.equal(r.nameKey, 'creme bar');
  assert.equal(r.source, 'overture');
  assert.equal(r.release, 'r2');
  assert.equal(r.website, null);
});

test('restaurantsInCells: loads missing cells, writes count 0 for empty ones', async () => {
  gsiSnapshot = [];
  const rows = await restaurantsInCells(['dnq82', 'dnq88']);
  assert.deepEqual(rows.map((r) => r.restaurantId), ['ov_a']);
  assert.equal(tables.cells.get('dnq82').count, 1);
  assert.equal(tables.cells.get('dnq88').count, 0);
  assert.ok(!s3Gets.includes('tiles/r2/dnq88.json'), 'empty cell must not probe S3');
  assert.ok(tables.restaurants.has('ov_a'));
});

test('restaurantsInCells: current cells skip S3, stale Overture rows hidden, user rows kept', async () => {
  tables.cells.set('dnq82', { gh5: 'dnq82', release: 'r2', count: 1 });
  gsiSnapshot = [
    { restaurantId: 'ov_a', gh5: 'dnq82', source: 'overture', release: 'r2' },
    { restaurantId: 'ov_gone', gh5: 'dnq82', source: 'overture', release: 'r1' },
    { restaurantId: 'u_1', gh5: 'dnq82', source: 'user' },
  ];
  const rows = await restaurantsInCells(['dnq82']);
  assert.deepEqual(rows.map((r) => r.restaurantId).sort(), ['ov_a', 'u_1']);
  assert.ok(!s3Gets.includes('tiles/r2/dnq82.json'));
});

test('splitCity: longest trailing city wins; no city gives null', () => {
  const index = { 'salt lake city ut': [40.76, -111.89, 'Salt Lake City, UT'], 'city ut': [1, 1, 'City, UT'], denver: [39.7, -105, 'Denver, CO'] };
  assert.deepEqual(splitCity('red iguana salt lake city ut', index), {
    name: 'red iguana', city: { lat: 40.76, lng: -111.89, label: 'Salt Lake City, UT' },
  });
  assert.equal(splitCity('denver', index).name, '');
  assert.equal(splitCity('joes pizza', index), null);
});

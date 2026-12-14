'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { docClient } = require('../shared/dynamo');
const { recomputeScores } = require('../shared/rollups');

process.env.VISITS_TABLE_NAME = 'visits';
process.env.USER_SCORES_TABLE_NAME = 'user-scores';
process.env.SCORES_TABLE_NAME = 'scores';

// GSI queries answer from `gsi`, a snapshot taken before the triggering
// write, so recomputeScores has to merge the write itself.
const tables = { 'user-scores': new Map(), scores: new Map() };
const gsi = { visits: [], 'user-scores': [] };

docClient.send = async (cmd) => {
  const { TableName, IndexName, Item, Key, ExpressionAttributeValues: v } = cmd.input;
  const keyOf = (o) => (TableName === 'scores' ? o.targetKey : `${o.userId}|${o.targetKey}`);
  switch (cmd.constructor.name) {
    case 'QueryCommand':
      if (IndexName === 'restaurant-index') {
        return { Items: gsi.visits.filter((x) => x.restaurantId === v[':r'] && x.userId === v[':u']) };
      }
      return { Items: gsi['user-scores'].filter((x) => x.targetKey === v[':t']) };
    case 'PutCommand':
      tables[TableName].set(keyOf(Item), Item);
      return {};
    case 'DeleteCommand':
      tables[TableName].delete(keyOf(Key));
      return {};
    default:
      throw new Error(`unexpected ${cmd.constructor.name}`);
  }
};

const others = ['u2', 'u3'].map((userId, i) => ({
  userId, targetKey: 'R#r1', restaurantId: 'r1', mean: 6 + i * 2, axes: { food: 6 + i * 2 },
}));

test('recomputeScores: a new visit lands in user-scores and the global row despite GSI lag', async () => {
  gsi.visits = [{ visitId: 'old', userId: 'u1', restaurantId: 'r1', overall: 4, ratings: { food: 4 }, visitedAt: '2026-01-01', dishRatings: [] }];
  gsi['user-scores'] = [...others, { userId: 'u1', targetKey: 'R#r1', mean: 4 }];
  const written = {
    visitId: 'new', userId: 'u1', restaurantId: 'r1', overall: 8, ratings: { food: 8 },
    visitedAt: '2026-02-01', dishRatings: [{ dishId: 'd1', score: 9 }],
  };

  await recomputeScores({ userId: 'u1', restaurantId: 'r1', dishIds: ['d1'], written });

  const mine = tables['user-scores'].get('u1|R#r1');
  assert.equal(mine.mean, 6); // (4 + 8) / 2
  assert.equal(mine.count, 2);
  assert.equal(mine.lastAt, '2026-02-01');

  const global = tables.scores.get('R#r1');
  assert.equal(global.raters, 3);
  assert.equal(global.mean, 6.67); // u2 6, u3 8, u1 6 (not the stale 4)
  assert.deepEqual(global.axes.food, { raters: 3, mean: 6.67 });

  assert.equal(tables['user-scores'].get('u1|D#d1').mean, 9);
  assert.equal(tables.scores.get('D#d1').raters, 1);
});

test('recomputeScores: deleting the only visit removes the user row and an orphaned global row', async () => {
  gsi.visits = [{ visitId: 'v1', userId: 'u1', restaurantId: 'r1', overall: 5, visitedAt: '2026-01-01', dishRatings: [{ dishId: 'd1', score: 5 }] }];
  gsi['user-scores'] = [...others, { userId: 'u1', targetKey: 'R#r1', mean: 5 }, { userId: 'u1', targetKey: 'D#d1', mean: 5 }];

  await recomputeScores({ userId: 'u1', restaurantId: 'r1', dishIds: ['d1'], deletedId: 'v1' });

  assert.equal(tables['user-scores'].has('u1|R#r1'), false);
  assert.equal(tables['user-scores'].has('u1|D#d1'), false);
  assert.equal(tables.scores.get('R#r1').raters, 2);
  assert.equal(tables.scores.has('D#d1'), false);
});

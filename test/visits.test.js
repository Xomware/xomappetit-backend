'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readVisitFields } = require('../shared/visits');

test('readVisitFields: log defaults and computed overall', () => {
  const f = readVisitFields({ privacy: 'friends', ratings: { food: 8, value: 6 }, dishRatings: [{ name: 'Pho', score: 9 }] });
  assert.equal(f.overall, 7);
  assert.equal(f.notes, '');
  assert.equal(f.privacy, 'friends');
  assert.ok(!Number.isNaN(Date.parse(f.visitedAt)));
  assert.deepEqual(f.dishRatings, [{ dishId: undefined, name: 'Pho', score: 9, notes: '' }]);
});

test('readVisitFields: privacy required on log, optional on edit', () => {
  assert.throws(() => readVisitFields({ ratings: {} }), /privacy/);
  assert.deepEqual(readVisitFields({ notes: ' better ' }, { partial: true }), { notes: 'better' });
});

test('readVisitFields: rejects bad dates, scores and dish entries', () => {
  const base = { privacy: 'public' };
  assert.throws(() => readVisitFields({ ...base, visitedAt: 'yesterday' }), RangeError);
  assert.throws(() => readVisitFields({ ...base, ratings: { food: 12 } }), RangeError);
  assert.throws(() => readVisitFields({ ...base, dishRatings: [{ name: 'x', score: 0 }] }), RangeError);
  assert.throws(() => readVisitFields({ ...base, dishRatings: [{ score: 5 }] }), /dishId or name/);
  assert.throws(() => readVisitFields({ ...base, notes: 'x'.repeat(2001) }), RangeError);
});

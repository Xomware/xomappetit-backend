'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const s = require('../shared/scores');

const visit = (ratings, extra = {}) => ({ ratings, overall: s.overallOf(ratings), visitedAt: '2026-12-01T00:00:00.000Z', ...extra });

test('readRatings: fills missing axes with null, accepts 1-10 integers', () => {
  assert.deepEqual(s.readRatings({ food: 10, vibe: 1 }), {
    food: 10, service: null, speed: null, crowd: null, vibe: 1, value: null,
  });
  assert.deepEqual(Object.values(s.readRatings(undefined)), [null, null, null, null, null, null]);
});

test('readRatings: rejects out-of-range, non-integers, unknown axes, non-objects', () => {
  assert.throws(() => s.readRatings({ food: 0 }), RangeError);
  assert.throws(() => s.readRatings({ food: 11 }), RangeError);
  assert.throws(() => s.readRatings({ food: 7.5 }), RangeError);
  assert.throws(() => s.readRatings({ food: '7' }), RangeError);
  assert.throws(() => s.readRatings({ taste: 7 }), /unknown rating axis/);
  assert.throws(() => s.readRatings([7]), RangeError);
});

test('overallOf: mean of non-null axes, null when none', () => {
  assert.equal(s.overallOf({ food: 9, service: 6, speed: null }), 7.5);
  assert.equal(s.overallOf({ food: 7, service: 8, vibe: 8 }), 7.67);
  assert.equal(s.overallOf({ food: null }), null);
});

test('userRestaurantRollup: per-user mean over visits, per-axis means, latest visit', () => {
  const r = s.userRestaurantRollup([
    visit({ food: 10, service: 6 }, { visitedAt: '2026-01-01' }),
    visit({ food: 6 }, { visitedAt: '2026-03-01' }),
    visit({}, { visitedAt: '2026-02-01' }), // unrated visit counts as a visit, not a score
  ]);
  assert.equal(r.mean, 7); // (8 + 6) / 2
  assert.equal(r.count, 3);
  assert.equal(r.lastAt, '2026-03-01');
  assert.equal(r.axes.food, 8);
  assert.equal(r.axes.service, 6);
  assert.equal(r.axes.vibe, null);
  assert.equal(s.userRestaurantRollup([]), null);
  assert.equal(s.userRestaurantRollup([visit({})]).mean, null);
});

test('userDishRollup: only visits that rated the dish', () => {
  const visits = [
    visit({}, { dishRatings: [{ dishId: 'd1', score: 9 }, { dishId: 'd2', score: 2 }] }),
    visit({}, { dishRatings: [{ dishId: 'd1', score: 6 }] }),
    visit({}, { dishRatings: [] }),
  ];
  assert.deepEqual(s.userDishRollup(visits, 'd1'), { mean: 7.5, count: 2, lastAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(s.userDishRollup(visits, 'd3'), null);
});

test('aggregate: each user counts once (mean of user means) and bayes uses C=5 m=6.5', () => {
  // One user with many visits is still one rollup row: mean of 10, 4, 7 = 7.
  const agg = s.aggregate([{ mean: 10 }, { mean: 4 }, { mean: 7 }, { mean: null }]);
  assert.equal(agg.raters, 3);
  assert.equal(agg.mean, 7);
  assert.equal(agg.bayes, Math.round(((5 * 6.5 + 3 * 7) / 8) * 100) / 100); // 6.69
  assert.equal(agg.axes, undefined);
});

test('aggregate: axes averaged per axis over users who rated it', () => {
  const agg = s.aggregate([
    { mean: 8, axes: { food: 8, service: null } },
    { mean: 6, axes: { food: 6, service: 4 } },
  ]);
  assert.deepEqual(agg.axes.food, { raters: 2, mean: 7 });
  assert.deepEqual(agg.axes.service, { raters: 1, mean: 4 });
  assert.deepEqual(agg.axes.vibe, { raters: 0, mean: null });
});

test('toScore: mean, bayes and the rater count withheld below 3 raters', () => {
  assert.deepEqual(s.toScore({ raters: 1, mean: 9, bayes: 6.92 }), { mean: null, raters: 0 });
  assert.deepEqual(s.toScore({ raters: 2, mean: 9, bayes: 7.21 }), { mean: null, raters: 0 });
  assert.deepEqual(s.toScore({ raters: 3, mean: 9, bayes: 7.44 }), { mean: 9, raters: 3, bayes: 7.44 });
  assert.deepEqual(s.toScore(undefined), { mean: null, raters: 0 });
});

test('axesScore: each axis gated on its own rater count', () => {
  const out = s.axesScore({ food: { raters: 3, mean: 8 }, service: { raters: 2, mean: 9 } });
  assert.equal(out.food, 8);
  assert.equal(out.service, null);
  assert.equal(out.value, null);
});

test('myScore: own mean shown with no gate', () => {
  assert.deepEqual(s.myScore({ mean: 9 }), { mean: 9, raters: 1 });
  assert.equal(s.myScore({ mean: null }), null);
  assert.equal(s.myScore(undefined), null);
});

test('friendsScore: only friends count, still gated at 3', () => {
  const rows = [
    { userId: 'f1', mean: 9 }, { userId: 'f2', mean: 7 }, { userId: 'x', mean: 1 },
  ];
  assert.deepEqual(s.friendsScore(rows, new Set(['f1', 'f2'])), { mean: null, raters: 0 });
  rows.push({ userId: 'f3', mean: 8 });
  assert.deepEqual(s.friendsScore(rows, new Set(['f1', 'f2', 'f3'])), { mean: 8, raters: 3, bayes: 7.06 });
});

test('canSeeVisit: owner always, public unless blocked, friends-only for friends, private never', () => {
  const friends = new Set(['f']);
  const blocked = new Set(['b']);
  const see = (v) => s.canSeeVisit(v, 'me', friends, blocked);
  assert.equal(see({ userId: 'me', privacy: 'private' }), true);
  assert.equal(see({ userId: 'x', privacy: 'public' }), true);
  assert.equal(see({ userId: 'b', privacy: 'public' }), false);
  assert.equal(see({ userId: 'f', privacy: 'friends' }), true);
  assert.equal(see({ userId: 'x', privacy: 'friends' }), false);
  assert.equal(see({ userId: 'f', privacy: 'private' }), false);
});

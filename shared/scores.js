'use strict';

// Pure scoring math. Rules are in docs/features/dining-pivot/PLAN.md
// ("Decisions carried in"); storage lives in shared/rollups.js.

const AXES = ['food', 'service', 'speed', 'crowd', 'vibe', 'value'];
const MIN_RATERS = 3;
const BAYES_C = 5;
const BAYES_M = 6.5;
const PRIVACIES = ['public', 'friends', 'private'];

const round2 = (n) => Math.round(n * 100) / 100;

function mean(values) {
  const nums = values.filter((v) => typeof v === 'number');
  if (!nums.length) return null;
  return nums.reduce((s, v) => s + v, 0) / nums.length;
}

const isScore = (v) => Number.isInteger(v) && v >= 1 && v <= 10;

// Throws RangeError on anything but an object of known axes with null or 1-10 integers.
function readRatings(input) {
  if (input === undefined || input === null) input = {};
  if (typeof input !== 'object' || Array.isArray(input)) throw new RangeError('ratings must be an object');
  for (const key of Object.keys(input)) {
    if (!AXES.includes(key)) throw new RangeError(`unknown rating axis: ${key}`);
  }
  const out = {};
  for (const axis of AXES) {
    const v = input[axis];
    if (v === undefined || v === null) { out[axis] = null; continue; }
    if (!isScore(v)) throw new RangeError(`${axis} must be an integer from 1 to 10`);
    out[axis] = v;
  }
  return out;
}

function overallOf(ratings) {
  const m = mean(AXES.map((a) => ratings?.[a]));
  return m === null ? null : round2(m);
}

const latest = (visits) => visits.reduce((max, v) => (v.visitedAt > max ? v.visitedAt : max), '');

// One user's rollup of their visits to one restaurant. `mean` is null when
// none of the visits rated an axis; the row still exists so /restaurants/mine
// lists the place.
function userRestaurantRollup(visits) {
  if (!visits.length) return null;
  const m = mean(visits.map((v) => v.overall));
  const axes = {};
  for (const axis of AXES) {
    const a = mean(visits.map((v) => v.ratings?.[axis]));
    axes[axis] = a === null ? null : round2(a);
  }
  return { mean: m === null ? null : round2(m), count: visits.length, lastAt: latest(visits), axes };
}

function userDishRollup(visits, dishId) {
  const rated = visits.filter((v) => (v.dishRatings || []).some((d) => d.dishId === dishId));
  if (!rated.length) return null;
  const scores = rated.flatMap((v) => v.dishRatings.filter((d) => d.dishId === dishId).map((d) => d.score));
  return { mean: round2(mean(scores)), count: rated.length, lastAt: latest(rated) };
}

const bayes = (m, n) => round2((BAYES_C * BAYES_M + n * m) / (BAYES_C + n));

// Each user counts once: the aggregate is the mean of per-user means.
function aggregate(userRows) {
  const rated = userRows.filter((r) => typeof r.mean === 'number');
  const m = mean(rated.map((r) => r.mean));
  const out = {
    raters: rated.length,
    mean: m === null ? null : round2(m),
    bayes: m === null ? null : bayes(m, rated.length),
  };
  if (userRows.some((r) => r.axes)) {
    out.axes = {};
    for (const axis of AXES) {
      const vals = userRows.map((r) => r.axes?.[axis]).filter((v) => typeof v === 'number');
      out.axes[axis] = { raters: vals.length, mean: vals.length ? round2(mean(vals)) : null };
    }
  }
  return out;
}

// Public Score shape. Below MIN_RATERS everything is withheld: with C and m
// known, bayes alone gives a single rater's score back, and a count of 1
// reveals that someone (possibly a friend, privately) went there.
function toScore(agg) {
  if (!(agg?.raters >= MIN_RATERS) || typeof agg.mean !== 'number') return { mean: null, raters: 0 };
  return { mean: agg.mean, raters: agg.raters, bayes: agg.bayes };
}

function axesScore(axes) {
  const out = {};
  for (const axis of AXES) {
    const a = axes?.[axis];
    out[axis] = a && a.raters >= MIN_RATERS ? a.mean : null;
  }
  return out;
}

const myScore = (row) => (row && typeof row.mean === 'number' ? { mean: row.mean, raters: 1 } : null);

// Score over only the user rows whose userId is in `friendIds`.
const friendsScore = (userRows, friendIds) =>
  toScore(aggregate(userRows.filter((r) => friendIds.has(r.userId))));

// Whether `callerId` may see a visit. `blockedIds` is who the caller blocked
// (shared/blocks.js is one-directional).
function canSeeVisit(visit, callerId, friendIds, blockedIds) {
  if (visit.userId === callerId) return true;
  if (blockedIds.has(visit.userId)) return false;
  if (visit.privacy === 'public') return true;
  if (visit.privacy === 'friends') return friendIds.has(visit.userId);
  return false;
}

module.exports = {
  AXES,
  MIN_RATERS,
  BAYES_C,
  BAYES_M,
  PRIVACIES,
  isScore,
  readRatings,
  overallOf,
  userRestaurantRollup,
  userDishRollup,
  aggregate,
  toScore,
  axesScore,
  myScore,
  friendsScore,
  canSeeVisit,
};

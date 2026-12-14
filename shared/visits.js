'use strict';

const { batchGet } = require('./dynamo');
const { ensureDish } = require('./dishes');
const { PRIVACIES, isScore, readRatings, overallOf } = require('./scores');

// Validation failures throw RangeError; handlers turn that into a 400.

const MAX_NOTES = 2000;
const MAX_DISH_NOTES = 1000;
const MAX_DISH_RATINGS = 50;

function readNotes(v, max, field) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string' || v.length > max) throw new RangeError(`${field} must be a string of at most ${max} characters`);
  return v.trim();
}

/**
 * Validates visit fields from a request body. With `partial`, absent fields
 * are left out of the result (edit); otherwise they get defaults (log).
 * `dishRatings` entries keep their raw dishId/name for resolveDishRatings.
 */
function readVisitFields(body, { partial = false } = {}) {
  const out = {};
  const has = (k) => body[k] !== undefined;

  if (has('visitedAt')) {
    const t = typeof body.visitedAt === 'string' ? Date.parse(body.visitedAt) : NaN;
    if (Number.isNaN(t)) throw new RangeError('visitedAt must be an ISO 8601 date');
    out.visitedAt = new Date(t).toISOString();
  } else if (!partial) {
    out.visitedAt = new Date().toISOString();
  }

  if (has('ratings') || !partial) {
    out.ratings = readRatings(body.ratings);
    out.overall = overallOf(out.ratings);
  }

  if (has('notes') || !partial) out.notes = readNotes(body.notes, MAX_NOTES, 'notes');

  if (has('privacy') || !partial) {
    if (!PRIVACIES.includes(body.privacy)) throw new RangeError(`privacy must be one of ${PRIVACIES.join(', ')}`);
    out.privacy = body.privacy;
  }

  if (has('dishRatings') || !partial) {
    const list = body.dishRatings ?? [];
    if (!Array.isArray(list) || list.length > MAX_DISH_RATINGS) {
      throw new RangeError(`dishRatings must be an array of at most ${MAX_DISH_RATINGS}`);
    }
    out.dishRatings = list.map((d) => {
      if (!d || typeof d !== 'object') throw new RangeError('each dishRating must be an object');
      if (!isScore(d.score)) throw new RangeError('dish score must be an integer from 1 to 10');
      const dishId = typeof d.dishId === 'string' && d.dishId ? d.dishId : undefined;
      const name = typeof d.name === 'string' && d.name.trim() ? d.name : undefined;
      if (!dishId && !name) throw new RangeError('each dishRating needs a dishId or name');
      return { dishId, name, score: d.score, notes: readNotes(d.notes, MAX_DISH_NOTES, 'dish notes') };
    });
  }
  return out;
}

// Turns validated dishRatings into stored [{ dishId, name, score, notes }],
// creating dishes given by name. A dishId must belong to the restaurant.
async function resolveDishRatings(restaurantId, ratings, userId) {
  const ids = [...new Set(ratings.filter((d) => d.dishId).map((d) => d.dishId))];
  const found = new Map(
    (await batchGet(process.env.DISHES_TABLE_NAME, ids.map((dishId) => ({ dishId }))))
      .map((d) => [d.dishId, d])
  );

  const out = [];
  for (const d of ratings) {
    let dish;
    if (d.dishId) {
      dish = found.get(d.dishId);
      if (!dish || dish.restaurantId !== restaurantId) throw new RangeError(`unknown dish: ${d.dishId}`);
    } else {
      dish = await ensureDish(restaurantId, { name: d.name }, userId);
    }
    if (out.some((o) => o.dishId === dish.dishId)) throw new RangeError(`dish rated twice: ${dish.name}`);
    out.push({ dishId: dish.dishId, name: dish.name, score: d.score, notes: d.notes });
  }
  return out;
}

module.exports = { readVisitFields, resolveDishRatings };

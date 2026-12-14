'use strict';

const { getUserId } = require('../../shared/auth');
const { ok, badRequest, serverError } = require('../../shared/response');
const { cellsAround, distanceM, validLatLng } = require('../../shared/geohash');
const { nameKey } = require('../../shared/names');
const { restaurantsInCells } = require('../../shared/tiles');

const MAX_RESULTS = 200;

/**
 * Restaurants in the 9 geohash-5 cells around a point, nearest first.
 * Loads stale or missing cells from the tiles bucket first.
 */
exports.handler = async (event) => {
  try {
    getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { lat, lng } = body;
    if (!validLatLng(lat, lng)) return badRequest('lat and lng must be valid coordinates');
    const q = nameKey(body.q);

    const all = await restaurantsInCells(cellsAround(lat, lng));
    const restaurants = all
      .filter((r) => !q || r.nameKey.includes(q))
      .map((r) => ({ ...r, distanceM: distanceM(lat, lng, r.lat, r.lng) }))
      .sort((a, b) => a.distanceM - b.distanceM)
      .slice(0, MAX_RESULTS)
      .map((r) => ({ ...r, me: null, everyone: { mean: null, raters: 0 } }));

    return ok({ restaurants });
  } catch (err) {
    console.error('restaurants-nearby error:', err);
    return serverError(err.message);
  }
};

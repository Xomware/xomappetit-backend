'use strict';

const { getUserId } = require('../../shared/auth');
const { ok, badRequest, serverError } = require('../../shared/response');
const { cellsWithin, distanceM, validLatLng } = require('../../shared/geohash');
const { nameKey } = require('../../shared/names');
const { restaurantsInCells } = require('../../shared/tiles');
const { restaurantKey, myRows, globalRows } = require('../../shared/rollups');
const { myScore, toScore } = require('../../shared/scores');

const MAX_RESULTS = 200;
const MILE_M = 1609.344;
// Past 25 mi the cell count (~290) makes a cold search too slow for API
// Gateway's 29 s; farther places are reached by naming the city instead.
const RADII_MI = [3, 10, 25];

/**
 * Restaurants within `radiusMi` (3, 10 or 25; default 3) of a point, nearest
 * first. Loads stale or missing cells from the tiles bucket first.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { lat, lng } = body;
    if (!validLatLng(lat, lng)) return badRequest('lat and lng must be valid coordinates');
    const radiusMi = body.radiusMi ?? 3;
    if (!RADII_MI.includes(radiusMi)) return badRequest(`radiusMi must be one of ${RADII_MI.join(', ')}`);
    const radiusM = radiusMi * MILE_M;
    const q = nameKey(body.q);

    const all = await restaurantsInCells(cellsWithin(lat, lng, radiusM));
    const nearest = all
      .filter((r) => !q || r.nameKey.includes(q))
      .map((r) => ({ ...r, distanceM: distanceM(lat, lng, r.lat, r.lng) }))
      .filter((r) => r.distanceM <= radiusM)
      .sort((a, b) => a.distanceM - b.distanceM)
      .slice(0, MAX_RESULTS);

    const keys = nearest.map((r) => restaurantKey(r.restaurantId));
    const [mine, global] = await Promise.all([myRows(userId, keys), globalRows(keys)]);
    const restaurants = nearest.map((r, i) => ({
      ...r,
      me: myScore(mine.get(keys[i])),
      everyone: toScore(global.get(keys[i])),
    }));

    return ok({ restaurants, radiusMi });
  } catch (err) {
    console.error('restaurants-nearby error:', err);
    return serverError(err.message);
  }
};

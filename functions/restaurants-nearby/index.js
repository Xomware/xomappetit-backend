'use strict';

const { getUserId } = require('../../shared/auth');
const { ok, badRequest, serverError } = require('../../shared/response');
const { cellsWithin, distanceM, validLatLng } = require('../../shared/geohash');
const { nameKey } = require('../../shared/names');
const { restaurantsInCells, cityIndex, splitCity } = require('../../shared/tiles');
const { restaurantKey, myRows, globalRows } = require('../../shared/rollups');
const { myScore, toScore } = require('../../shared/scores');

const MAX_RESULTS = 200;
const MILE_M = 1609.344;
// Past 25 mi the cell count (~290) makes a cold search too slow for API
// Gateway's 29 s; farther places are reached by naming the city instead.
const RADII_MI = [3, 10, 25];
const CITY_RADIUS_MI = 10;

async function search(lat, lng, radiusM, q) {
  const all = await restaurantsInCells(cellsWithin(lat, lng, radiusM));
  return all
    .filter((r) => !q || r.nameKey.includes(q))
    .map((r) => ({ ...r, distanceM: distanceM(lat, lng, r.lat, r.lng) }))
    .filter((r) => r.distanceM <= radiusM)
    .sort((a, b) => a.distanceM - b.distanceM)
    .slice(0, MAX_RESULTS);
}

/**
 * Restaurants within `radiusMi` (3, 10 or 25; default 3) of a point, nearest
 * first. When `q` finds nothing there and ends in a city ("guard and grace
 * denver"), searches 10 mi around that city instead and returns it as
 * `center`. Loads stale or missing cells from the tiles bucket first.
 */
exports.handler = async (event) => {
  try {
    const userId = getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { lat, lng } = body;
    if (!validLatLng(lat, lng)) return badRequest('lat and lng must be valid coordinates');
    const radiusMi = body.radiusMi ?? 3;
    if (!RADII_MI.includes(radiusMi)) return badRequest(`radiusMi must be one of ${RADII_MI.join(', ')}`);
    const q = nameKey(body.q);

    let nearest = await search(lat, lng, radiusMi * MILE_M, q);
    let center = null;
    // Only after a miss, so a name that ends in a town ("taco bell") still
    // finds the one down the street.
    const index = !nearest.length && q ? await cityIndex() : null;
    const hit = index && splitCity(q, index);
    if (hit) {
      const inCity = await search(hit.city.lat, hit.city.lng, CITY_RADIUS_MI * MILE_M, hit.name);
      if (inCity.length) {
        nearest = inCity;
        center = hit.city;
      }
    }

    const keys = nearest.map((r) => restaurantKey(r.restaurantId));
    const [mine, global] = await Promise.all([myRows(userId, keys), globalRows(keys)]);
    const restaurants = nearest.map((r, i) => ({
      ...r,
      me: myScore(mine.get(keys[i])),
      everyone: toScore(global.get(keys[i])),
    }));

    return ok({ restaurants, radiusMi: center ? CITY_RADIUS_MI : radiusMi, center });
  } catch (err) {
    console.error('restaurants-nearby error:', err);
    return serverError(err.message);
  }
};

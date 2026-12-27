'use strict';

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

function encode(lat, lng, precision = 5) {
  let latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
  let hash = '';
  let bit = 0;
  let ch = 0;
  let evenBit = true;
  while (hash.length < precision) {
    if (evenBit) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) { ch = (ch << 1) | 1; lngMin = mid; } else { ch <<= 1; lngMax = mid; }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) { ch = (ch << 1) | 1; latMin = mid; } else { ch <<= 1; latMax = mid; }
    }
    evenBit = !evenBit;
    if (++bit === 5) {
      hash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

function bounds(hash) {
  let latMin = -90, latMax = 90, lngMin = -180, lngMax = 180;
  let evenBit = true;
  for (const c of hash) {
    const idx = BASE32.indexOf(c);
    if (idx === -1) throw new Error(`Invalid geohash character: ${c}`);
    for (let n = 4; n >= 0; n--) {
      const on = (idx >> n) & 1;
      if (evenBit) {
        const mid = (lngMin + lngMax) / 2;
        if (on) lngMin = mid; else lngMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (on) latMin = mid; else latMax = mid;
      }
      evenBit = !evenBit;
    }
  }
  return { latMin, latMax, lngMin, lngMax };
}

const wrapLng = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;

// Re-encodes the centre shifted by one cell height/width. Rows at the poles
// would repeat a cell; nothing we serve is near a pole.
function neighbours(hash) {
  const { latMin, latMax, lngMin, lngMax } = bounds(hash);
  const dLat = latMax - latMin;
  const dLng = lngMax - lngMin;
  const lat = (latMin + latMax) / 2;
  const lng = (lngMin + lngMax) / 2;
  const out = {};
  const dirs = { n: [1, 0], ne: [1, 1], e: [0, 1], se: [-1, 1], s: [-1, 0], sw: [-1, -1], w: [0, -1], nw: [1, -1] };
  for (const [dir, [dy, dx]] of Object.entries(dirs)) {
    out[dir] = encode(lat + dy * dLat, wrapLng(lng + dx * dLng), hash.length);
  }
  return out;
}

// The cell containing the point plus its 8 neighbours.
function cellsAround(lat, lng, precision = 5) {
  const center = encode(lat, lng, precision);
  return [center, ...Object.values(neighbours(center))];
}

// Every cell that overlaps the circle, found by walking the circle's bounding
// box one cell at a time and keeping cells whose nearest point is in range.
function cellsWithin(lat, lng, radiusM, precision = 5) {
  const { latMin, latMax, lngMin, lngMax } = bounds(encode(lat, lng, precision));
  const dLat = latMax - latMin;
  const dLng = lngMax - lngMin;
  const latR = radiusM / 111_320;
  const lngR = latR / Math.cos(lat * Math.PI / 180);
  const cells = new Set();
  for (let y = lat - latR - dLat; y <= lat + latR + dLat; y += dLat) {
    for (let x = lng - lngR - dLng; x <= lng + lngR + dLng; x += dLng) {
      const hash = encode(Math.max(-90, Math.min(90, y)), wrapLng(x), precision);
      const b = bounds(hash);
      const nearLat = Math.max(b.latMin, Math.min(b.latMax, lat));
      const nearLng = Math.max(b.lngMin, Math.min(b.lngMax, lng));
      if (distanceM(lat, lng, nearLat, nearLng) <= radiusM) cells.add(hash);
    }
  }
  return [...cells];
}

function distanceM(lat1, lng1, lat2, lng2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6371000 * Math.asin(Math.sqrt(a)));
}

const validLatLng = (lat, lng) =>
  typeof lat === 'number' && typeof lng === 'number'
  && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

module.exports = { encode, bounds, neighbours, cellsAround, cellsWithin, distanceM, validLatLng };

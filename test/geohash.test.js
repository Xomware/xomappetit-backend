'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { encode, bounds, neighbours, cellsAround, cellsWithin, distanceM, validLatLng } = require('../shared/geohash');

test('encode: known reference values', () => {
  assert.equal(encode(57.64911, 10.40744, 11), 'u4pruydqqvj');
  assert.equal(encode(42.6, -5.6, 5), 'ezs42');
  assert.equal(encode(37.8324, 112.5584, 9), 'ww8p1r4t8');
});

test('bounds: contains the encoded point', () => {
  const b = bounds(encode(35.2271, -80.8431, 5));
  assert.ok(b.latMin <= 35.2271 && 35.2271 <= b.latMax);
  assert.ok(b.lngMin <= -80.8431 && -80.8431 <= b.lngMax);
  assert.throws(() => bounds('dqcja'), /Invalid geohash/);
});

test('neighbours: all 8 directions for dqcjq', () => {
  assert.deepEqual(neighbours('dqcjq'), {
    n: 'dqcjw', ne: 'dqcjx', e: 'dqcjr', se: 'dqcjp',
    s: 'dqcjn', sw: 'dqcjj', w: 'dqcjm', nw: 'dqcjt',
  });
});

test('neighbours: wrap across the antimeridian', () => {
  const e = neighbours(encode(0.1, 179.99, 5)).e;
  assert.equal(e, encode(0.1, -179.99, 5));
});

test('cellsAround: centre first, 9 distinct cells', () => {
  const cells = cellsAround(35.2271, -80.8431);
  assert.equal(cells[0], encode(35.2271, -80.8431, 5));
  assert.equal(new Set(cells).size, 9);
});

test('cellsWithin: covers every point in the circle, grows with the radius', () => {
  const here = [39.7392, -104.9903];
  const r = 10 * 1609.344;
  const cells = new Set(cellsWithin(...here, r));
  assert.ok(cells.has(encode(...here, 5)));
  for (let deg = 0; deg < 360; deg += 15) {
    const t = (deg * Math.PI) / 180;
    const lat = here[0] + ((r * 0.99) / 111320) * Math.cos(t);
    const lng = here[1] + ((r * 0.99) / 111320 / Math.cos((here[0] * Math.PI) / 180)) * Math.sin(t);
    assert.ok(cells.has(encode(lat, lng, 5)), `missing cell at ${deg} deg`);
  }
  assert.ok(cellsWithin(...here, 3 * 1609.344).length < cells.size);
  assert.ok(cells.size < cellsWithin(...here, 25 * 1609.344).length);
});

test('distanceM: Charlotte to Raleigh is ~207 km', () => {
  const d = distanceM(35.2271, -80.8431, 35.7796, -78.6382);
  assert.ok(Math.abs(d - 207000) < 3000, `got ${d}`);
  assert.equal(distanceM(1, 1, 1, 1), 0);
});

test('validLatLng: rejects strings and out-of-range', () => {
  assert.equal(validLatLng(35.2, -80.8), true);
  assert.equal(validLatLng('35.2', -80.8), false);
  assert.equal(validLatLng(91, 0), false);
  assert.equal(validLatLng(0, -181), false);
  assert.equal(validLatLng(undefined, 0), false);
});

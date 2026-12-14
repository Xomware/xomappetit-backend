'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nameKey, dishIdFor } = require('../shared/names');

test('nameKey: lowercases, strips accents, collapses punctuation', () => {
  assert.equal(nameKey('  Crème Brûlée!! '), 'creme brulee');
  assert.equal(nameKey("Mr. Stumpy's Axe-Throwing"), 'mr stumpy s axe throwing');
  assert.equal(nameKey('Pho   #1'), 'pho 1');
  assert.equal(nameKey('Jalapeño Poppers'), 'jalapeno poppers');
});

test('nameKey: non-strings and symbol-only input give empty string', () => {
  assert.equal(nameKey(undefined), '');
  assert.equal(nameKey(42), '');
  assert.equal(nameKey('!!!'), '');
});

test('dishIdFor: deterministic, d_ + 20 hex, scoped to restaurant', () => {
  const a = dishIdFor('ov_123', 'creme brulee');
  assert.match(a, /^d_[0-9a-f]{20}$/);
  assert.equal(a, dishIdFor('ov_123', 'creme brulee'));
  assert.notEqual(a, dishIdFor('ov_456', 'creme brulee'));
  // sha1('ov_123|creme brulee')
  assert.equal(a, 'd_' + require('crypto').createHash('sha1').update('ov_123|creme brulee').digest('hex').slice(0, 20));
});

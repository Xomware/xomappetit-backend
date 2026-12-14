'use strict';

const crypto = require('crypto');

function nameKey(name) {
  if (typeof name !== 'string') return '';
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function dishIdFor(restaurantId, key) {
  const hex = crypto.createHash('sha1').update(`${restaurantId}|${key}`).digest('hex');
  return `d_${hex.slice(0, 20)}`;
}

module.exports = { nameKey, dishIdFor };

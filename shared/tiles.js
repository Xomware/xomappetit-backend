'use strict';

const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { PutCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient, batchGet, batchPut, queryAll, mapLimit } = require('./dynamo');
const { nameKey } = require('./names');

// Lazy restaurant loading. See docs/features/dining-pivot/PLAN.md
// ("Restaurant loading"). Tiles are written by scripts/build-tiles.py.

const s3 = new S3Client({});
const LATEST_TTL_MS = 10 * 60 * 1000;

let latestCache = null; // { release, cells: Set<gh5>, citiesFile, fetchedAt }
let citiesCache = null; // { release, index }

async function readJson(key) {
  const res = await s3.send(new GetObjectCommand({ Bucket: process.env.TILES_BUCKET, Key: key }));
  return JSON.parse(await res.Body.transformToString());
}

// index.json lists every gh5 that has a tile, so a cell absent from it is
// genuinely empty. Probing for the tile instead would read a missing key as
// AccessDenied without s3:ListBucket, and an IAM mistake would get cached as
// thousands of empty cells.
async function latest() {
  if (latestCache && Date.now() - latestCache.fetchedAt < LATEST_TTL_MS) return latestCache;
  const { release, cities: citiesFile } = await readJson('tiles/latest.json');
  const cells = latestCache?.release === release
    ? latestCache.cells
    : new Set(await readJson(`tiles/${release}/index.json`));
  latestCache = { release, cells, citiesFile, fetchedAt: Date.now() };
  return latestCache;
}

// { "denver co": [lat, lng, "Denver, CO"], "denver": [...] } from the tile
// build, or null for a release built before cities.json existed.
async function cityIndex() {
  const { release, citiesFile } = await latest();
  if (!citiesFile) return null;
  if (citiesCache?.release !== release) {
    citiesCache = { release, index: await readJson(`tiles/${release}/${citiesFile}`) };
  }
  return citiesCache.index;
}

// Splits "guard and grace denver co" into the name and a city from the
// index, trying the longest trailing run of words first so "salt lake city ut"
// wins over "city ut". Null when the query doesn't end in a city.
function splitCity(q, index) {
  const words = q.split(' ');
  for (let n = Math.min(4, words.length); n >= 1; n--) {
    const hit = index[words.slice(-n).join(' ')];
    if (hit) return { name: words.slice(0, -n).join(' '), city: { lat: hit[0], lng: hit[1], label: hit[2] } };
  }
  return null;
}

function toRestaurant(row, gh5, release, now) {
  return {
    restaurantId: `ov_${row.id}`,
    name: row.name,
    nameKey: nameKey(row.name),
    category: row.category ?? null,
    address: row.address ?? null,
    city: row.city ?? null,
    region: row.region ?? null,
    postcode: row.postcode ?? null,
    website: row.website ?? null,
    phone: row.phone ?? null,
    lat: row.lat,
    lng: row.lng,
    gh5,
    source: 'overture',
    release,
    createdAt: now,
    updatedAt: now,
  };
}

// Loads any cell that is missing or from an older release. Returns
// Map<gh5, restaurants[]> for the cells loaded on this call, because the
// gh5-index GSI won't reliably show rows written a moment ago.
async function ensureCells(gh5s) {
  const { release, cells } = await latest();
  const rows = await batchGet(process.env.CELLS_TABLE_NAME, gh5s.map((gh5) => ({ gh5 })));
  const current = new Set(rows.filter((r) => r.release === release).map((r) => r.gh5));
  const stale = gh5s.filter((g) => !current.has(g));

  const loaded = new Map();
  // A 25 mi search can start ~290 cold cells.
  await mapLimit(stale, 12, async (gh5) => {
    const now = new Date().toISOString();
    const tile = cells.has(gh5) ? await readJson(`tiles/${release}/${gh5}.json`) : [];
    const restaurants = tile.map((row) => toRestaurant(row, gh5, release, now));
    await batchPut(process.env.RESTAURANTS_TABLE_NAME, restaurants);
    await docClient.send(new PutCommand({
      TableName: process.env.CELLS_TABLE_NAME,
      Item: { gh5, release, count: restaurants.length, loadedAt: now },
    }));
    loaded.set(gh5, restaurants);
  });
  return { release, loaded };
}

// Every restaurant in the given cells: current-release Overture rows plus
// user-added ones. Overture rows from an older release are places that
// dropped out of the data (closed, merged) and are hidden, not deleted,
// so existing visits keep resolving.
async function restaurantsInCells(gh5s) {
  const { release, loaded } = await ensureCells(gh5s);
  const byId = new Map();
  await mapLimit(gh5s, 16, async (gh5) => {
    const items = await queryAll({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      IndexName: 'gh5-index',
      KeyConditionExpression: 'gh5 = :g',
      ExpressionAttributeValues: { ':g': gh5 },
    });
    for (const r of [...items, ...(loaded.get(gh5) || [])]) {
      if (r.source === 'overture' && r.release !== release) continue;
      byId.set(r.restaurantId, r);
    }
  });
  return [...byId.values()];
}

module.exports = { ensureCells, restaurantsInCells, toRestaurant, cityIndex, splitCity };

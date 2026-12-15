'use strict';

const { GetCommand } = require('@aws-sdk/lib-dynamodb');
const { docClient } = require('../../shared/dynamo');
const { getUserId } = require('../../shared/auth');
const { ok, badRequest, notFound, gatewayTimeout, serverError } = require('../../shared/response');
const { callClaude } = require('../../shared/anthropic');
const { dishesAt } = require('../../shared/dishes');
const { nameKey } = require('../../shared/names');
const { MAX_HTML_BYTES, isValidUrl, fetchLimited, htmlToVisibleText } = require('../../shared/web');
const { MENU_PROMPT, sanitizeDishes, parseMenuJson } = require('../../shared/menu-draft');
const { extractMenuJsonLd } = require('../../shared/menu-jsonld');

// API Gateway cuts the request at 29 s; leave room for the DynamoDB reads.
const BUDGET_MS = 25_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 40_000;
const MIN_TEXT_CHARS = 50;
const MAX_TOKENS = 4096;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// The Messages API rejects an image whose bytes don't match media_type, so
// the type sent is the one the bytes say, not the one the client declared.
function sniffImage(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.subarray(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

function readImage(image) {
  if (!image || typeof image !== 'object' || !IMAGE_TYPES.includes(image.mediaType) || typeof image.data !== 'string') {
    throw new RangeError(`image must be { mediaType: ${IMAGE_TYPES.join(' | ')}, data: base64 }`);
  }
  const data = image.data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new RangeError('image.data must be base64');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) throw new RangeError('image must be at most 4 MB');
  const mediaType = sniffImage(bytes);
  if (!mediaType) throw new RangeError('image must be a JPEG, PNG or WebP');
  return { type: 'image', source: { type: 'base64', media_type: mediaType, data } };
}

const msLeft = (deadline) => Math.max(1, deadline - Date.now());

// One fetched URL as { url, html } or { url, blocks } (PDF or image).
async function fetchPage(url, deadline) {
  let res;
  try {
    res = await fetchLimited(url, {
      accept: 'text/html,application/xhtml+xml,application/pdf,image/*;q=0.8',
      maxBytes: MAX_FILE_BYTES,
      timeoutMs: Math.min(FETCH_TIMEOUT_MS, msLeft(deadline)),
    });
  } catch (err) {
    if (err.name === 'TimeoutError') throw err;
    throw new RangeError(`Could not fetch that URL (${err.message})`);
  }
  const type = res.contentType.split(';')[0].trim().toLowerCase();
  if (type.includes('html') || type.includes('xml')) {
    return { url: res.url, html: res.body.subarray(0, MAX_HTML_BYTES).toString('utf8') };
  }
  if (res.truncated) throw new RangeError('That file is larger than 5 MB');
  const data = res.body.toString('base64');
  if (type === 'application/pdf') {
    return { url: res.url, blocks: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }] };
  }
  const mediaType = type.startsWith('image/') && sniffImage(res.body);
  if (mediaType) return { url: res.url, blocks: [{ type: 'image', source: { type: 'base64', media_type: mediaType, data } }] };
  throw new RangeError(`Unsupported content type: ${type || 'unknown'}`);
}

// A prose answer ("I can't read this menu") means no menu, not an upstream
// failure: the client says so and offers a retry with a clearer photo.
async function askClaude(restaurant, blocks, deadline) {
  const { text, stopReason } = await callClaude({
    system: MENU_PROMPT,
    content: [...blocks, { type: 'text', text: `Restaurant: ${restaurant.name}. List the dishes on this menu as JSON.` }],
    maxTokens: MAX_TOKENS,
    signal: AbortSignal.timeout(msLeft(deadline)),
  });
  const dishes = sanitizeDishes(parseMenuJson(text, stopReason === 'max_tokens'));
  if (!dishes) console.warn(`dishes-import: unparseable answer (${stopReason}): ${text.slice(0, 300)}`);
  return dishes || [];
}

// JSON-LD first, following one hasMenu link if the page has no items.
async function importUrl(url, restaurant, deadline) {
  let page = await fetchPage(url, deadline);
  for (let hop = 0; page.html; hop++) {
    const { dishes, menuUrls } = extractMenuJsonLd(page.html, page.url);
    if (dishes.length) return { dishes, source: 'jsonld' };
    const next = menuUrls.find((u) => u !== page.url);
    if (!next || hop) break;
    // A dead hasMenu link shouldn't lose the page we already have.
    page = await fetchPage(next, deadline).catch((err) => {
      if (err instanceof RangeError) return page;
      throw err;
    });
  }
  let { blocks } = page;
  if (page.html) {
    const text = htmlToVisibleText(page.html).slice(0, MAX_TEXT_CHARS);
    if (text.length < MIN_TEXT_CHARS) throw new RangeError('No menu text found at that URL');
    blocks = [{ type: 'text', text: `Menu page ${page.url}:\n\n${text}` }];
  }
  return { dishes: await askClaude(restaurant, blocks, deadline), source: 'llm' };
}

/**
 * Draft dishes for a restaurant from a menu photo or a menu URL, for the
 * client to review and save through /dishes/add. Nothing is written.
 * Each dish has `exists: true` when the restaurant already has that nameKey.
 */
exports.handler = async (event) => {
  const deadline = Date.now() + BUDGET_MS;
  try {
    getUserId(event);
    const body = JSON.parse(event.body || '{}');
    const { restaurantId } = body;
    if (typeof restaurantId !== 'string' || !restaurantId) return badRequest('restaurantId is required');
    if ((body.image === undefined) === (body.url === undefined)) return badRequest('send exactly one of image or url');
    const image = body.image === undefined ? null : readImage(body.image);
    const url = typeof body.url === 'string' ? body.url.trim() : null;
    if (!image && (!isValidUrl(url) || url.length > 2048)) return badRequest('url must be a full http(s) URL');

    const { Item: restaurant } = await docClient.send(new GetCommand({
      TableName: process.env.RESTAURANTS_TABLE_NAME,
      Key: { restaurantId },
    }));
    if (!restaurant) return notFound('Restaurant not found');

    const { dishes, source } = image
      ? { dishes: await askClaude(restaurant, [image], deadline), source: 'llm' }
      : await importUrl(url, restaurant, deadline);

    const existing = new Set((await dishesAt(restaurantId)).map((d) => d.nameKey));
    return ok({ dishes: dishes.map((d) => ({ ...d, exists: existing.has(nameKey(d.name)) })), source });
  } catch (err) {
    if (err instanceof RangeError) return badRequest(err.message);
    if (err.name === 'TimeoutError') return gatewayTimeout('Menu import took too long; try a photo of one page');
    console.error('dishes-import error:', err);
    return serverError(err.message);
  }
};

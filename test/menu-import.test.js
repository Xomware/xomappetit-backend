'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { docClient } = require('../shared/dynamo');
const { install } = require('./helpers/fake-dynamo');
const { callClaude } = require('../shared/anthropic');
const { sanitizeDishes, parseMenuJson } = require('../shared/menu-draft');
const { extractMenuJsonLd } = require('../shared/menu-jsonld');

const ANTHROPIC = 'https://api.anthropic.com/v1/messages';
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(32)]);
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(32)]);

const ld = (obj) => `<html><head><script type="application/ld+json">${JSON.stringify(obj)}</script></head><body></body></html>`;
const menuText = (items) => `<html><body><h1>Dinner</h1>${items.map((i) => `<p>${i}</p>`).join('')}</body></html>`;

// Stubs global fetch: pages by URL, and the Messages API answering `reply`.
let pages;
let reply;
let claudeRequests;
const realFetch = global.fetch;
beforeEach(() => {
  pages = {};
  reply = { text: '{"dishes":[]}', stop_reason: 'end_turn' };
  claudeRequests = [];
  process.env.ANTHROPIC_API_KEY = 'test-key';
  global.fetch = async (url, init) => {
    if (url === ANTHROPIC) {
      claudeRequests.push(JSON.parse(init.body));
      if (reply instanceof Error) throw reply;
      return Response.json({ content: [{ type: 'text', text: reply.text }], stop_reason: reply.stop_reason });
    }
    const page = pages[url];
    if (!page) return new Response('nope', { status: 404, statusText: 'Not Found' });
    if (page instanceof Error) throw page;
    return new Response(page.body, { headers: { 'content-type': page.type } });
  };
});
afterEach(() => { global.fetch = realFetch; });

let data;
beforeEach(() => {
  data = install(docClient);
  data.restaurants.set('r1', { restaurantId: 'r1', name: 'Sushi Guru', nameKey: 'sushi guru' });
  data.dishes.set('d_1', { dishId: 'd_1', restaurantId: 'r1', name: 'Spicy Tuna Roll', nameKey: 'spicy tuna roll' });
});

const call = async (body) => {
  const res = await require('../functions/dishes-import/index.js').handler({
    body: JSON.stringify(body),
    requestContext: { authorizer: { claims: { sub: 'me' } } },
  });
  return { status: res.statusCode, body: JSON.parse(res.body) };
};

test('sanitizeDishes: drops nameless entries, dedupes by nameKey, reads prices', () => {
  assert.equal(sanitizeDishes(null), null);
  assert.equal(sanitizeDishes({ dishes: 'x' }), null);
  assert.equal(sanitizeDishes([]), null);
  assert.deepEqual(sanitizeDishes({
    dishes: [
      { name: '  Pho  Ga ', description: ' chicken   noodle soup ', price: 14.499 },
      { name: 'PHO GA!', price: 3 },
      { name: '!!!' },
      { name: 42 },
      null,
      { name: 'Banh Mi', price: '$9.50' },
      { name: 'Market Fish', price: 'MP' },
      { name: 'Water', price: 0, description: '' },
      { name: 'x'.repeat(201) },
    ],
  }), [
    { name: 'Pho Ga', description: 'chicken noodle soup', price: 14.5 },
    { name: 'Banh Mi', price: 9.5 },
    { name: 'Market Fish' },
    { name: 'Water' },
  ]);
  const many = sanitizeDishes({ dishes: Array.from({ length: 250 }, (_, i) => ({ name: `Dish ${i}` })) });
  assert.equal(many.length, 200);
});

test('parseMenuJson: fenced JSON; salvages closed dishes only when truncated', () => {
  assert.deepEqual(parseMenuJson('```json\n{"dishes":[{"name":"A"}]}\n```', false), { dishes: [{ name: 'A' }] });
  const cut = '{"dishes":[{"name":"A","price":1},{"name":"B","description":"x"},{"name":"C","desc';
  assert.equal(parseMenuJson(cut, false), null);
  assert.deepEqual(parseMenuJson(cut, true), { dishes: [{ name: 'A', price: 1 }, { name: 'B', description: 'x' }] });
  assert.equal(parseMenuJson('sorry, no menu', true), null);
});

test('extractMenuJsonLd: items nested under hasMenu sections, add-ons skipped', () => {
  const html = ld({
    '@context': 'https://schema.org',
    '@graph': [{
      '@type': 'Restaurant',
      name: 'Sushi Guru',
      hasMenu: {
        '@type': 'Menu',
        hasMenuSection: [{
          '@type': 'MenuSection',
          name: 'Rolls',
          hasMenuItem: [
            { '@type': 'MenuItem', name: 'Dragon Roll', description: 'eel, avocado', offers: { '@type': 'Offer', price: '15.00' } },
            { '@type': 'MenuItem', name: 'Rainbow Roll', offers: [{ price: 16 }], menuAddOn: [{ '@type': 'MenuItem', name: 'Extra Eel' }] },
          ],
        }],
      },
    }],
  }) + '<script type="application/ld+json">{ not json</script>';
  const { dishes, menuUrls } = extractMenuJsonLd(html, 'https://guru.example/');
  assert.deepEqual(dishes, [
    { name: 'Dragon Roll', description: 'eel, avocado', price: 15 },
    { name: 'Rainbow Roll', price: 16 },
  ]);
  assert.deepEqual(menuUrls, []);
});

test('extractMenuJsonLd: hasMenu as a URL is returned absolute', () => {
  const html = ld({ '@type': 'Restaurant', hasMenu: '/menu', menu: { '@id': '#menu' } });
  assert.deepEqual(extractMenuJsonLd(html, 'https://guru.example/home'), {
    dishes: [],
    menuUrls: ['https://guru.example/menu', 'https://guru.example/home'],
  });
});

test('callClaude: text prompts unchanged, content blocks and signal pass through', async () => {
  reply = { text: 'hi', stop_reason: 'max_tokens' };
  assert.deepEqual((await callClaude({ system: 's', prompt: 'hello' })).text, 'hi');
  assert.equal(claudeRequests[0].messages[0].content, 'hello');
  assert.equal(claudeRequests[0].model, 'claude-haiku-5-5');

  const blocks = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }];
  const res = await callClaude({ system: 's', content: blocks, signal: AbortSignal.timeout(1000) });
  assert.deepEqual(claudeRequests[1].messages[0].content, blocks);
  assert.equal(res.stopReason, 'max_tokens');
});

test('dishes-import url: JSON-LD menu skips the model and marks existing dishes', async () => {
  pages['https://guru.example/'] = {
    type: 'text/html; charset=utf-8',
    body: ld({ '@type': 'Menu', hasMenuItem: [{ '@type': 'MenuItem', name: 'Spicy Tuna Roll' }, { '@type': 'MenuItem', name: 'Miso Soup' }] }),
  };
  const { status, body } = await call({ restaurantId: 'r1', url: 'https://guru.example/' });
  assert.equal(status, 200);
  assert.equal(body.source, 'jsonld');
  assert.deepEqual(body.dishes, [{ name: 'Spicy Tuna Roll', exists: true }, { name: 'Miso Soup', exists: false }]);
  assert.equal(claudeRequests.length, 0);
});

test('dishes-import url: follows a hasMenu link to its JSON-LD', async () => {
  pages['https://guru.example/'] = { type: 'text/html', body: ld({ '@type': 'Restaurant', hasMenu: 'https://guru.example/menu' }) };
  pages['https://guru.example/menu'] = { type: 'text/html', body: ld({ '@type': 'MenuItem', name: 'Uni', offers: { price: 12 } }) };
  const { body } = await call({ restaurantId: 'r1', url: 'https://guru.example/' });
  assert.deepEqual(body, { dishes: [{ name: 'Uni', price: 12, exists: false }], source: 'jsonld' });
});

test('dishes-import url: page text goes to the model when there is no JSON-LD', async () => {
  pages['https://guru.example/'] = {
    type: 'text/html',
    body: menuText(['Spicy Tuna Roll 12', 'Salmon Nigiri 8', 'Edamame 5']) + '<script>var tracking = 1;</script>',
  };
  reply = { text: '{"dishes":[{"name":"spicy tuna roll","price":12},{"name":"Salmon Nigiri","price":8},{"name":"Edamame","price":5}]}', stop_reason: 'end_turn' };
  const { status, body } = await call({ restaurantId: 'r1', url: 'https://guru.example/' });
  assert.equal(status, 200);
  assert.equal(body.source, 'llm');
  assert.deepEqual(body.dishes.map((d) => [d.name, d.exists]), [['spicy tuna roll', true], ['Salmon Nigiri', false], ['Edamame', false]]);
  const [textBlock, ask] = claudeRequests[0].messages[0].content;
  assert.match(textBlock.text, /Salmon Nigiri 8/);
  assert.doesNotMatch(textBlock.text, /tracking/);
  assert.match(ask.text, /Sushi Guru/);
  assert.match(claudeRequests[0].system, /untrusted/);
});

test('dishes-import url: a PDF goes to the model as a document block', async () => {
  pages['https://guru.example/menu.pdf'] = { type: 'application/pdf', body: Buffer.from('%PDF-1.7 fake') };
  reply = { text: '{"dishes":[{"name":"Omakase","price":120}]}', stop_reason: 'end_turn' };
  const { body } = await call({ restaurantId: 'r1', url: 'https://guru.example/menu.pdf' });
  assert.deepEqual(body.dishes, [{ name: 'Omakase', price: 120, exists: false }]);
  const doc = claudeRequests[0].messages[0].content[0];
  assert.equal(doc.type, 'document');
  assert.equal(Buffer.from(doc.source.data, 'base64').toString(), '%PDF-1.7 fake');
});

test('dishes-import image: sends the sniffed media type; truncated output keeps closed dishes', async () => {
  reply = { text: '{"dishes":[{"name":"Gyoza","price":7},{"name":"Karaa', stop_reason: 'max_tokens' };
  const { status, body } = await call({
    restaurantId: 'r1',
    image: { mediaType: 'image/jpeg', data: `data:image/png;base64,${PNG.toString('base64')}` },
  });
  assert.equal(status, 200);
  assert.deepEqual(body, { dishes: [{ name: 'Gyoza', price: 7, exists: false }], source: 'llm' });
  const img = claudeRequests[0].messages[0].content[0];
  assert.equal(img.type, 'image');
  assert.equal(img.source.media_type, 'image/png');
});

test('dishes-import: validates input', async () => {
  const jpeg = { mediaType: 'image/jpeg', data: JPEG.toString('base64') };
  const status = async (body) => (await call(body)).status;
  assert.equal(await status({ url: 'https://guru.example/' }), 400);
  assert.equal(await status({ restaurantId: 'r1' }), 400);
  assert.equal(await status({ restaurantId: 'r1', image: jpeg, url: 'https://guru.example/' }), 400);
  assert.equal(await status({ restaurantId: 'r1', url: 'ftp://guru.example/' }), 400);
  assert.equal(await status({ restaurantId: 'r1', image: { mediaType: 'image/gif', data: jpeg.data } }), 400);
  assert.equal(await status({ restaurantId: 'r1', image: { mediaType: 'image/jpeg', data: 'not base64!' } }), 400);
  assert.equal(await status({ restaurantId: 'r1', image: { mediaType: 'image/jpeg', data: Buffer.from('GIF89a').toString('base64') } }), 400);
  const big = Buffer.concat([JPEG, Buffer.alloc(4 * 1024 * 1024)]).toString('base64');
  assert.equal(await status({ restaurantId: 'r1', image: { mediaType: 'image/jpeg', data: big } }), 400);
  assert.equal(await status({ restaurantId: 'nope', image: jpeg }), 404);
  assert.equal(claudeRequests.length, 0);
});

test('dishes-import: upstream failures map to 400 and 504; a prose answer is no dishes', async () => {
  assert.equal((await call({ restaurantId: 'r1', url: 'https://guru.example/missing' })).status, 400);

  pages['https://guru.example/blank'] = { type: 'text/html', body: '<html><body>Loading…</body></html>' };
  assert.equal((await call({ restaurantId: 'r1', url: 'https://guru.example/blank' })).status, 400);

  pages['https://guru.example/zip'] = { type: 'application/zip', body: 'PK' };
  assert.equal((await call({ restaurantId: 'r1', url: 'https://guru.example/zip' })).status, 400);

  const jpeg = { mediaType: 'image/jpeg', data: JPEG.toString('base64') };
  reply = { text: 'I cannot read this image.', stop_reason: 'end_turn' };
  assert.deepEqual(await call({ restaurantId: 'r1', image: jpeg }), { status: 200, body: { dishes: [], source: 'llm' } });

  reply = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  assert.equal((await call({ restaurantId: 'r1', image: jpeg })).status, 504);

  pages['https://guru.example/slow'] = new DOMException('timeout', 'TimeoutError');
  assert.equal((await call({ restaurantId: 'r1', url: 'https://guru.example/slow' })).status, 504);
});

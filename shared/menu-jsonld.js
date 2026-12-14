'use strict';

const { sanitizeDishes } = require('./menu-draft');

const isType = (node, type) =>
  [].concat(node['@type'] || []).some((t) => t === type || String(t).endsWith(`/${type}`));

function absoluteUrl(href, base) {
  if (typeof href !== 'string' || !href) return null;
  try {
    const u = new URL(href, base);
    u.hash = ''; // an @id like "#menu" names a node on this page, not another page
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function offerPrice(offers) {
  return [].concat(offers || []).map((o) => o?.price).find((p) => p !== undefined && p !== null);
}

/**
 * schema.org MenuItems from the page's JSON-LD islands, wherever they sit
 * (Restaurant.hasMenu, Menu.hasMenuSection, MenuSection.hasMenuItem,
 * @graph). `menuUrls` are hasMenu/menu values that point elsewhere,
 * absolute against `pageUrl`, for when the page has no items itself.
 */
function extractMenuJsonLd(html, pageUrl) {
  const items = [];
  const menuUrls = [];

  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (isType(node, 'MenuItem')) {
      // Not descending: a MenuItem's menuAddOn entries aren't dishes.
      items.push({ name: node.name, description: node.description, price: offerPrice(node.offers) });
      return;
    }
    for (const key of ['hasMenu', 'menu']) {
      for (const v of [].concat(node[key] || [])) {
        const url = absoluteUrl(typeof v === 'string' ? v : v?.url || v?.['@id'], pageUrl);
        if (url && !menuUrls.includes(url)) menuUrls.push(url);
      }
    }
    Object.values(node).forEach(walk);
  };

  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed;
    try {
      parsed = JSON.parse(m[1].trim());
    } catch {
      continue; // malformed island; others may still parse
    }
    walk(parsed);
  }
  return { dishes: sanitizeDishes({ dishes: items }), menuUrls };
}

module.exports = { extractMenuJsonLd };

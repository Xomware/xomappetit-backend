'use strict';

const { ok, badRequest, serverError } = require('../../shared/response');
const { getUserId } = require('../../shared/auth');
const { extractRecipeJsonLd } = require('../../shared/recipe-jsonld');
const { callClaude, extractJson } = require('../../shared/anthropic');
const { schemaPrompt, sanitizeDraft } = require('../../shared/recipe-draft');
const { isValidUrl, fetchWithLimit, htmlToVisibleText } = require('../../shared/web');

/**
 * POST /recipes/import-url
 *
 * Body: { url: string }
 * Returns: { draft, source: 'json-ld' | 'claude' }
 *
 * Strategy:
 *   1. Fetch the URL, capture up to ~800KB of HTML
 *   2. Try schema.org Recipe JSON-LD extraction (works for most recipe sites — no LLM cost)
 *   3. Fall back to Claude Haiku reading the visible text
 */
exports.handler = async (event) => {
  try {
    getUserId(event); // require auth — discards return; throws if absent
    const body = JSON.parse(event.body || '{}');
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (!isValidUrl(url)) return badRequest('Provide a full http(s) URL');

    const html = await fetchWithLimit(url);

    const fromJsonLd = extractRecipeJsonLd(html);
    if (fromJsonLd && fromJsonLd.name && fromJsonLd.ingredients.length > 0) {
      return ok({ draft: fromJsonLd, source: 'json-ld' });
    }

    const text = htmlToVisibleText(html).slice(0, 40_000);
    if (!text || text.length < 200) {
      return badRequest('Could not extract recipe text from that URL');
    }

    const { text: rawJson } = await callClaude({
      system: schemaPrompt(),
      prompt: `Source URL: ${url}\n\nVisible page text:\n\n${text}`,
      maxTokens: 4096,
    });
    const parsed = extractJson(rawJson);
    const draft = sanitizeDraft(parsed);
    if (!draft || !draft.name) {
      return badRequest('Could not parse a recipe from that URL');
    }
    return ok({ draft, source: 'claude' });
  } catch (err) {
    console.error('recipes-import-url error:', err);
    return serverError(err.message || 'Import failed');
  }
};

'use strict';

const MAX_HTML_BYTES = 800_000;
const FETCH_TIMEOUT_MS = 12_000;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

function isValidUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// GETs `url`, reading at most `maxBytes` of the body. Aborts with a
// TimeoutError after `timeoutMs`, including while the body streams in.
async function fetchLimited(url, { accept, maxBytes, timeoutMs }) {
  const res = await fetch(url, {
    headers: { 'user-agent': USER_AGENT, accept, 'accept-language': 'en-US,en;q=0.9' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Fetch ${res.status} ${res.statusText}`);
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;
  let truncated = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      chunks.push(value.subarray(0, value.byteLength - (received - maxBytes)));
      truncated = true;
      try { await reader.cancel(); } catch { /* ignore */ }
      break;
    }
    chunks.push(value);
  }
  return { url: res.url || url, contentType: res.headers.get('content-type') || '', body: Buffer.concat(chunks), truncated };
}

async function fetchWithLimit(url) {
  const { contentType, body } = await fetchLimited(url, {
    accept: 'text/html,application/xhtml+xml',
    maxBytes: MAX_HTML_BYTES,
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  if (!contentType.includes('html') && !contentType.includes('xml')) {
    throw new Error(`Unsupported content-type: ${contentType}`);
  }
  return body.toString('utf8');
}

/**
 * Strip script/style and tags from HTML so the LLM gets visible body text.
 * Cheap and good enough — we don't need DOM perfection.
 */
function htmlToVisibleText(html) {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { MAX_HTML_BYTES, isValidUrl, fetchLimited, fetchWithLimit, htmlToVisibleText };

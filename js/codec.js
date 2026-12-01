// Pure helpers with no DOM access, so they can be tested in Node.

/** Encode a string as base64 of its UTF-8 bytes (GitHub's Contents API format). */
export function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Decode base64 (GitHub wraps it in newlines) into a UTF-8 string. */
export function base64ToUtf8(b64) {
  const clean = String(b64).replace(/\s+/g, '');
  const bytes = typeof Uint8Array.fromBase64 === 'function'
    ? Uint8Array.fromBase64(clean)
    : Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Find the first http(s) link inside shared text ("Look at this https://… !"). */
export function extractUrl(text) {
  if (!text) return '';
  const match = String(text).match(/https?:\/\/[^\s<>"'`]+/i);
  if (!match) return '';
  let url = match[0];
  // Drop trailing punctuation that belongs to the sentence, not the link.
  while (/[.,;:!?'"»]$/.test(url) || (url.endsWith(')') && count(url, '(') < count(url, ')'))) {
    url = url.slice(0, -1);
  }
  return url;
}

function count(str, ch) {
  return str.split(ch).length - 1;
}

/** Returns a normalized http(s) URL string, or '' when the input isn't a usable link. */
export function normalizeUrl(input) {
  const raw = extractUrl(input) || String(input ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    url.hash = url.hash === '#' ? '' : url.hash;
    return url.href;
  } catch {
    return '';
  }
}

/** Key used to spot duplicates: ignores protocol, "www.", trailing slash and tracking params. */
export function urlKey(href) {
  try {
    const url = new URL(href);
    for (const param of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$|igsh$|si$|mc_)/i.test(param)) url.searchParams.delete(param);
    }
    const host = url.hostname.replace(/^www\./, '');
    const path = url.pathname.replace(/\/+$/, '');
    const query = url.searchParams.toString();
    return `${host}${path}${query ? `?${query}` : ''}`.toLowerCase();
  } catch {
    return String(href).toLowerCase();
  }
}

export function domainOf(href) {
  try {
    return new URL(href).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Read the JSON object a model wrote, tolerating code fences and a sentence
 * before or after it. Returns a cleaned {readable, title, summary, tags} or null.
 */
export function parseModelJson(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const candidates = [];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) candidates.push(fence[1]);
  candidates.push(text);
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate.trim());
      if (value && typeof value === 'object' && !Array.isArray(value)) return cleanSummary(value);
    } catch {
      // try the next candidate
    }
  }
  return null;
}

export function cleanSummary(value) {
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const readable = value.readable === true || value.readable === 'true';
  return {
    readable,
    title: str(value.title).slice(0, 300),
    summary: readable ? str(value.summary).slice(0, 1500) : '',
    tags: cleanTags(value.tags),
  };
}

export function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',') : [];
  const seen = new Set();
  const out = [];
  for (const tag of list) {
    if (typeof tag !== 'string') continue;
    const clean = tag.trim().toLowerCase().replace(/^#/, '').replace(/\s+/g, ' ').slice(0, 40);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 8);
}

/** Apply queued changes to a list of links. Each op is idempotent (upsert or delete by id). */
export function applyOps(links, ops) {
  const byId = new Map(links.map((link) => [link.id, link]));
  for (const op of ops) {
    if (op.kind === 'upsert' && op.link?.id) {
      byId.set(op.link.id, op.link);
    } else if (op.kind === 'delete' && op.id) {
      byId.delete(op.id);
    }
  }
  return [...byId.values()].toSorted((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
}

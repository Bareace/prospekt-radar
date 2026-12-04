import http from 'node:http';
import crypto from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractNextData, parsePublisherPage, parseSearchPage, publisherPageUrl, searchPageUrl, toSlug } from './kaufda.js';
import { RETAILERS, RETAILER_BY_ID, publicRetailer } from './retailers.js';
import { ConfigError, mergeConfig } from './pushconfig.js';
import { isValidSubscription, sendPush } from './webpush.js';
import { TranslateError } from './translate.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

export const DEFAULTS = {
  defaultCity: 'Karlsruhe',
  // Leaflets change at most once a day, so there is no point asking more often.
  storeTtlMs: 30 * 60 * 1000,
  maxOffersPerStore: 120,
  searchTtlMs: 30 * 60 * 1000,
  // kaufDA only has pages for keywords it knows; remember misses for longer.
  missTtlMs: 6 * 60 * 60 * 1000,
  // Translation characters one visitor may spend per day (DeepL's free plan is limited).
  translateBudgetPerIp: 20_000,
  upstreamTimeoutMs: 12_000,
  userAgent: 'prospekt-radar/1.0 (personal, non-commercial; +https://github.com/Bareace/prospekt-radar)',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

class TtlCache {
  constructor(maxEntries = 500) { this.map = new Map(); this.max = maxEntries; }
  get(key) {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) { this.map.delete(key); return undefined; }
    return hit.value;
  }
  set(key, value, ttlMs) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value);
    this.map.set(key, { value, expires: Date.now() + ttlMs });
  }
}

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

async function readJsonBody(req, limit = 16 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'body_too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'invalid_json'); }
}

function sameSecret(a, b) {
  const h = (x) => crypto.createHash('sha256').update(String(x ?? '')).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

function sendJson(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(body));
}

const CITY_RE = /^[\p{L} .'-]{2,40}$/u;

function readCity(query, cfg) {
  const city = (query.get('city') ?? '').trim() || cfg.defaultCity;
  if (!CITY_RE.test(city)) throw new HttpError(400, 'invalid_city');
  return city;
}

export function createApp(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const fetchImpl = cfg.fetch ?? globalThis.fetch;
  const cache = new TtlCache();
  const inflight = new Map();

  /** Fetches a kaufDA page and returns its parsed __NEXT_DATA__, or null on 404. */
  async function kaufdaPage(url, ttlMs) {
    const cached = cache.get(url);
    if (cached !== undefined) return cached;
    // Collapse concurrent identical requests into one upstream call.
    if (inflight.has(url)) return inflight.get(url);
    const p = (async () => {
      const r = await fetchImpl(url, {
        headers: { Accept: 'text/html', 'Accept-Language': 'de-DE,de;q=0.9', 'User-Agent': cfg.userAgent },
        signal: AbortSignal.timeout(cfg.upstreamTimeoutMs),
      });
      if (r.status === 404) {
        cache.set(url, null, cfg.missTtlMs);
        return null;
      }
      if (!r.ok) throw new Error(`upstream ${r.status}`);
      const next = extractNextData(await r.text());
      cache.set(url, next, ttlMs);
      return next;
    })().finally(() => inflight.delete(url));
    inflight.set(url, p);
    return p;
  }

  async function handleStore(query, res) {
    const retailer = RETAILER_BY_ID.get(query.get('id') ?? '');
    if (!retailer) throw new HttpError(400, 'unknown_store');
    const city = readCity(query, cfg);
    const next = await kaufdaPage(publisherPageUrl(city, retailer), cfg.storeTtlMs);
    if (!next) throw new HttpError(404, 'store_not_found_in_city');
    const parsed = parsePublisherPage(next, retailer);
    sendJson(res, 200, { ...parsed, offers: accumulate(`${toSlug(city)}/${retailer.id}`, parsed.offers), fetchedAt: Date.now() });
  }

  // kaufDA shows 16 offers per store and changes which 16 from time to time.
  // Keep every offer we've seen while it's still valid, so everyone gets the
  // same (and a growing) list instead of whichever 16 were shown last.
  const seenOffers = new Map(); // "City/store" → Map(id → offer)
  function accumulate(key, fresh, now = Date.now()) {
    const seen = seenOffers.get(key) ?? new Map();
    for (const o of fresh) seen.set(o.id, o);
    for (const [id, o] of seen) if (o.validUntil && o.validUntil < now) seen.delete(id);
    while (seen.size > cfg.maxOffersPerStore) seen.delete(seen.keys().next().value);
    seenOffers.set(key, seen);
    const freshIds = new Set(fresh.map((o) => o.id));
    // Newest selection first, in kaufDA's order; then the ones seen earlier.
    return [...fresh, ...[...seen.values()].filter((o) => !freshIds.has(o.id))];
  }

  async function handleSearch(query, res) {
    const q = (query.get('q') ?? '').trim();
    if (toSlug(q).length < 2 || q.length > 60) throw new HttpError(400, 'invalid_query');
    const city = readCity(query, cfg);
    // Someone using the app in Turkish or English may search "süt"; kaufDA needs "Milch".
    let searchedAs = q;
    if (cfg.translator && ['tr', 'en'].includes(query.get('lang'))) {
      try { searchedAs = await cfg.translator.toGerman(q); } catch (err) { console.error('[translate]', err.message); }
      if (toSlug(searchedAs).length < 2) searchedAs = q;
    }
    const next = await kaufdaPage(searchPageUrl(city, searchedAs), cfg.searchTtlMs);
    if (!next) return sendJson(res, 200, { query: q, searchedAs, found: false, keyword: null, offers: [], fetchedAt: Date.now() });
    const parsed = parseSearchPage(next);
    sendJson(res, 200, { query: q, searchedAs, found: true, ...parsed, fetchedAt: Date.now() });
  }

  // ---- translation of product names (see src/translate.js)
  const spentByIp = new Map(); // ip → { day, chars }

  async function handleTranslate(req, res) {
    if (!cfg.translator) throw new HttpError(503, 'translate_not_configured');
    const body = await readJsonBody(req, 64 * 1024);
    const lang = body.to;
    if (!['tr', 'en'].includes(lang)) throw new HttpError(400, 'unsupported_language');
    const texts = Array.isArray(body.texts) ? body.texts.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.slice(0, 400)) : [];
    if (!texts.length || texts.length > 60) throw new HttpError(400, 'invalid_texts');

    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
    const day = new Date().toISOString().slice(0, 10);
    const spent = spentByIp.get(ip)?.day === day ? spentByIp.get(ip) : { day, chars: 0 };
    const cost = cfg.translator.uncached(texts, lang).reduce((n, t) => n + t.length, 0);
    if (spent.chars + cost > cfg.translateBudgetPerIp) throw new HttpError(429, 'translate_budget');
    spent.chars += cost;
    if (spentByIp.size > 5000) spentByIp.clear();
    spentByIp.set(ip, spent);

    try {
      sendJson(res, 200, { translations: await cfg.translator.translate(texts, lang) });
    } catch (err) {
      if (err instanceof TranslateError) throw new HttpError(err.code === 'quota_exceeded' ? 429 : 502, err.code);
      throw err;
    }
  }

  // ---- notifications (see src/pushconfig.js and scripts/notify.js)
  const pushReady = () => Boolean(cfg.vapid && cfg.notifyToken && cfg.configStore);

  function checkToken(body) {
    if (!pushReady()) throw new HttpError(503, 'push_not_configured');
    if (!sameSecret(body.token, cfg.notifyToken)) throw new HttpError(401, 'wrong_token');
  }

  async function handlePushConfig(req, res) {
    const body = await readJsonBody(req);
    checkToken(body);
    const current = await cfg.configStore.read();
    let next;
    try {
      next = mergeConfig(current, body);
    } catch (err) {
      if (err instanceof ConfigError) throw new HttpError(err.code === 'too_many_devices' ? 409 : 400, err.code);
      throw err;
    }
    await cfg.configStore.write(next);
    sendJson(res, 200, { ok: true, devices: next.devices.length });
  }

  async function handlePushTest(req, res) {
    const body = await readJsonBody(req);
    checkToken(body);
    if (!isValidSubscription(body.subscription)) throw new HttpError(400, 'invalid_subscription');
    const r = await sendPush(body.subscription, {
      title: 'Prospekt Radar',
      body: String(body.text ?? '').slice(0, 120) || '✓',
      url: '/#/',
      tag: 'test',
    }, cfg.vapid, { fetch: fetchImpl });
    sendJson(res, r.ok ? 200 : 502, { ok: r.ok, status: r.status });
  }

  async function serveStatic(pathname, res) {
    const rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const file = path.resolve(PUBLIC_DIR, `.${rel}`);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if (!(await stat(file)).isFile()) throw new Error('not a file');
      const body = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
    }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' });
        return res.end();
      }
      if (req.method === 'POST') {
        switch (url.pathname) {
          case '/api/push/config': return await handlePushConfig(req, res);
          case '/api/push/test': return await handlePushTest(req, res);
          case '/api/translate': return await handleTranslate(req, res);
          default: return sendJson(res, 405, { error: 'method_not_allowed' });
        }
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
      switch (url.pathname) {
        case '/api/push/key': return sendJson(res, 200, { enabled: pushReady(), publicKey: pushReady() ? cfg.vapid.publicKey : null });
        case '/healthz': return sendJson(res, 200, { ok: true });
        case '/api/retailers': return sendJson(res, 200, { defaultCity: cfg.defaultCity, translate: Boolean(cfg.translator), retailers: RETAILERS.map(publicRetailer) });
        case '/api/store': return await handleStore(url.searchParams, res);
        case '/api/search': return await handleSearch(url.searchParams, res);
        default: return await serveStatic(url.pathname, res);
      }
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.code });
      console.error(`[${req.method} ${url.pathname}]`, err.message);
      if (!res.headersSent) sendJson(res, 502, { error: 'upstream_unavailable' });
    }
  });
}

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractNextData, parsePublisherPage, parseSearchPage, publisherPageUrl, searchPageUrl, toSlug } from './kaufda.js';
import { RETAILERS, RETAILER_BY_ID, publicRetailer } from './retailers.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

export const DEFAULTS = {
  defaultCity: 'Karlsruhe',
  // Leaflets change at most once a day, so there is no point asking more often.
  storeTtlMs: 30 * 60 * 1000,
  searchTtlMs: 30 * 60 * 1000,
  // kaufDA only has pages for keywords it knows; remember misses for longer.
  missTtlMs: 6 * 60 * 60 * 1000,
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
    sendJson(res, 200, { ...parsePublisherPage(next, retailer), fetchedAt: Date.now() });
  }

  async function handleSearch(query, res) {
    const q = (query.get('q') ?? '').trim();
    if (toSlug(q).length < 2 || q.length > 60) throw new HttpError(400, 'invalid_query');
    const city = readCity(query, cfg);
    const next = await kaufdaPage(searchPageUrl(city, q), cfg.searchTtlMs);
    if (!next) return sendJson(res, 200, { query: q, found: false, keyword: null, offers: [], fetchedAt: Date.now() });
    const parsed = parseSearchPage(next);
    sendJson(res, 200, { query: q, found: true, ...parsed, fetchedAt: Date.now() });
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
        res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET' });
        return res.end();
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method_not_allowed' });
      switch (url.pathname) {
        case '/healthz': return sendJson(res, 200, { ok: true });
        case '/api/retailers': return sendJson(res, 200, { defaultCity: cfg.defaultCity, retailers: RETAILERS.map(publicRetailer) });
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

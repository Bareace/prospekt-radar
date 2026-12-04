import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { storeNext, searchNext, toHtml } from './fixtures.js';

const calls = [];
let server;
let base;

function fakeFetch(url) {
  calls.push(url);
  const html = (body) => Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/html' } }));
  if (url.endsWith('/Karlsruhe/Lidl/p-r74')) return html(toHtml(storeNext()));
  if (url.endsWith('/Karlsruhe/Angebote/Nutella')) return html(toHtml(searchNext()));
  if (url.endsWith('/Karlsruhe/REWE/p-r101')) return Promise.resolve(new Response('busy', { status: 503 }));
  return Promise.resolve(new Response('not found', { status: 404 }));
}

before(async () => {
  server = createApp({ fetch: fakeFetch });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('lists retailers without internal fields', async () => {
  const { status, body } = await get('/api/retailers');
  assert.equal(status, 200);
  assert.equal(body.defaultCity, 'Karlsruhe');
  assert.ok(body.retailers.some((r) => r.id === 'dm'));
  assert.equal(body.retailers[0].kaufda, undefined);
});

test('store endpoint parses and caches', async () => {
  const before = calls.length;
  const a = await get('/api/store?id=lidl');
  const b = await get('/api/store?id=lidl&city=Karlsruhe');
  assert.equal(a.status, 200);
  assert.equal(a.body.retailer, 'lidl');
  assert.ok(Array.isArray(a.body.brochures));
  assert.equal(b.status, 200);
  assert.equal(calls.length - before, 1, 'second request is served from cache');
});

test('store endpoint validates input and reports upstream problems', async () => {
  assert.deepEqual((await get('/api/store?id=nope')).body, { error: 'unknown_store' });
  assert.deepEqual((await get('/api/store?id=lidl&city=<script>')).body, { error: 'invalid_city' });
  const missing = await get('/api/store?id=dm');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'store_not_found_in_city');
  const down = await get('/api/store?id=rewe');
  assert.equal(down.status, 502);
});

test('search endpoint: hits and unknown keywords', async () => {
  const hit = await get('/api/search?q=nutella');
  assert.equal(hit.status, 200);
  assert.equal(hit.body.found, true);
  assert.equal(hit.body.offers.length, 2);
  const miss = await get('/api/search?q=zahnpasta');
  assert.equal(miss.status, 200);
  assert.equal(miss.body.found, false);
  assert.deepEqual(miss.body.offers, []);
  assert.equal((await get('/api/search?q=a')).status, 400);
});

test('serves the app shell and blocks path traversal', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Prospekt Radar/);
  const t = await fetch(`${base}/..%2f..%2fpackage.json`);
  assert.notEqual(t.status, 200);
});

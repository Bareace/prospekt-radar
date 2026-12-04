import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTranslator } from '../src/translate.js';
import { createApp } from '../src/app.js';
import { planNotifications } from '../src/notify.js';
import { searchNext, toHtml } from './fixtures.js';

// A stand-in for DeepL: knows a few words, records what it was sent.
const DICT = { 'TR:Hähnchen-Brustfilet': 'Tavuk göğüs fileto', 'TR:Mit Lidl Plus': 'Lidl Plus ile', 'EN-GB:Hähnchen-Brustfilet': 'Chicken breast fillet', 'DE:süt': 'Milch', 'DE:Nutella': 'Nutella' };
function fakeDeepl(calls) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, auth: init.headers.Authorization });
    if (init.headers.Authorization.includes('empty')) return new Response('{}', { status: 456 });
    return Response.json({
      translations: body.text.map((t) => ({
        text: DICT[`${body.target_lang}:${t}`] ?? `[${t}]`,
        detected_source_language: body.source_lang ?? (t === 'Nutella' || t === 'Milch' ? 'DE' : 'TR'),
      })),
    });
  };
}

test('translator batches, caches and picks the free-plan host', async () => {
  const calls = [];
  const tr = createTranslator({ apiKey: 'abc:fx', fetch: fakeDeepl(calls) });
  const out = await tr.translate(['Hähnchen-Brustfilet', 'Mit Lidl Plus', 'Hähnchen-Brustfilet'], 'tr');
  assert.deepEqual(out, { 'Hähnchen-Brustfilet': 'Tavuk göğüs fileto', 'Mit Lidl Plus': 'Lidl Plus ile' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api-free.deepl.com/v2/translate');
  assert.equal(calls[0].auth, 'DeepL-Auth-Key abc:fx');
  assert.deepEqual(calls[0].body.text, ['Hähnchen-Brustfilet', 'Mit Lidl Plus']);
  assert.equal(calls[0].body.source_lang, 'DE');
  assert.match(calls[0].body.context, /German supermarket/);

  await tr.translate(['Hähnchen-Brustfilet'], 'tr');
  assert.equal(calls.length, 1, 'served from cache');
  assert.deepEqual(await tr.translate(['Hähnchen-Brustfilet'], 'en'), { 'Hähnchen-Brustfilet': 'Chicken breast fillet' });
  assert.equal(calls.at(-1).body.target_lang, 'EN-GB');
  assert.equal(tr.charsSent, 'Hähnchen-Brustfilet'.length * 2 + 'Mit Lidl Plus'.length);
});

test('toGerman keeps German input and translates other languages', async () => {
  const tr = createTranslator({ apiKey: 'abc', fetch: fakeDeepl([]) });
  assert.equal(await tr.toGerman('süt'), 'Milch');
  assert.equal(await tr.toGerman('Nutella'), 'Nutella');
});

test('quota errors are reported as such', async () => {
  const tr = createTranslator({ apiKey: 'empty:fx', fetch: fakeDeepl([]) });
  await assert.rejects(tr.translate(['x'], 'tr'), /quota_exceeded/);
});

test('notifications use translated titles when given', () => {
  const now = Date.UTC(2026, 11, 4, 6);
  const offer = { id: 'a', retailer: 'lidl', title: 'Hähnchen-Brustfilet', price: 4.99, oldPrice: 7.99, discountPct: 38, conditions: [], validFrom: now - 1, validUntil: now + 1e8 };
  const data = { stores: { lidl: { offers: [offer], brochures: [] } }, searches: {} };
  const cfg = { lang: 'tr', stores: ['lidl'], watch: ['Hähnchen'], rules: { watch: true, deals: false, brochures: false } };
  const first = planNotifications(data, cfg, { sent: {} }, { now });
  assert.deepEqual(first.titles, ['Hähnchen-Brustfilet']);
  const second = planNotifications(data, cfg, { sent: {} }, { now, titleOf: (s) => (s === 'Hähnchen-Brustfilet' ? 'Tavuk göğüs fileto' : s) });
  assert.match(second.messages[0].body, /^Tavuk göğüs fileto: Lidl, 4,99 € \(−38 %\)$/);
});

// ---------------------------------------------------------------- endpoints

let server;
let base;
const calls = [];
const kaufdaUrls = [];

before(async () => {
  const deepl = fakeDeepl(calls);
  server = createApp({
    translator: createTranslator({ apiKey: 'abc:fx', fetch: deepl }),
    translateBudgetPerIp: 60,
    fetch: async (url) => {
      kaufdaUrls.push(url);
      return url.endsWith('/Angebote/Milch') ? new Response(toHtml(searchNext()), { status: 200 }) : new Response('', { status: 404 });
    },
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

test('retailers say whether translation is available', async () => {
  assert.equal((await (await fetch(`${base}/api/retailers`)).json()).translate, true);
});

test('translate endpoint validates input and enforces the per-visitor budget', async () => {
  const ok = await post('/api/translate', { texts: ['Hähnchen-Brustfilet'], to: 'tr' });
  assert.deepEqual(ok.body, { translations: { 'Hähnchen-Brustfilet': 'Tavuk göğüs fileto' } });
  assert.equal((await post('/api/translate', { texts: ['x'], to: 'fr' })).status, 400);
  assert.equal((await post('/api/translate', { texts: [], to: 'tr' })).status, 400);
  // Cached texts are free; new ones count against the budget (60 chars in this test).
  assert.equal((await post('/api/translate', { texts: ['Hähnchen-Brustfilet'], to: 'tr' })).status, 200);
  assert.equal((await post('/api/translate', { texts: ['a'.repeat(50)], to: 'tr' })).status, 429);
});

test('search translates the query to German for kaufDA', async () => {
  const r = await (await fetch(`${base}/api/search?q=s%C3%BCt&lang=tr`)).json();
  assert.equal(r.searchedAs, 'Milch');
  assert.equal(r.found, true);
  assert.ok(kaufdaUrls.at(-1).endsWith('/Karlsruhe/Angebote/Milch'));
  const de = await (await fetch(`${base}/api/search?q=Milch`)).json();
  assert.equal(de.searchedAs, 'Milch');
});

test('translate endpoint says so when not set up', async () => {
  const bare = createApp({});
  await new Promise((r) => bare.listen(0, r));
  const r = await fetch(`http://localhost:${bare.address().port}/api/translate`, { method: 'POST', body: '{"texts":["x"],"to":"tr"}' });
  assert.equal(r.status, 503);
  bare.close();
});

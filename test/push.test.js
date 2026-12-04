import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { encryptPayload, generateVapidKeys, vapidAuthorization, isValidSubscription, sendPush } from '../src/webpush.js';
import { mergeConfig, normalizeConfig, ConfigError, MAX_DEVICES } from '../src/pushconfig.js';
import { planNotifications } from '../src/notify.js';
import { dealScore, bestDeals, matchesKeyword } from '../public/deals.js';
import { createApp } from '../src/app.js';

// A browser-side key pair, like the one inside a real PushSubscription.
function fakeSubscription(host = 'fcm.googleapis.com') {
  const ua = crypto.createECDH('prime256v1');
  ua.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    ua,
    auth,
    sub: { endpoint: `https://${host}/fcm/send/${crypto.randomBytes(6).toString("hex")}`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } },
  };
}

// What the browser does on receipt (RFC 8291), to check our encryption.
function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ciphertext = body.subarray(21 + idlen);
  const secret = ua.computeSecret(asPublic);
  const hk = (s, ikm, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = hk(auth, secret, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]), 32);
  const cek = hk(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hk(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ciphertext.subarray(-16));
  const plain = Buffer.concat([d.update(ciphertext.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2, 'last-record delimiter');
  return plain.subarray(0, -1).toString('utf8');
}

test('encryptPayload round-trips through RFC 8291 decryption', () => {
  const { ua, auth, sub } = fakeSubscription();
  const body = encryptPayload(JSON.stringify({ title: 'Hallo', body: 'Nutella 2,49 €' }), sub);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.deepEqual(JSON.parse(decrypt(body, ua, auth)), { title: 'Hallo', body: 'Nutella 2,49 €' });
});

test('VAPID header carries a valid ES256 signature for the push origin', () => {
  const vapid = { ...generateVapidKeys(), subject: 'mailto:test@example.com' };
  const header = vapidAuthorization('https://fcm.googleapis.com/fcm/send/x', vapid);
  const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, vapid.publicKey);
  const [h, p, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'mailto:test@example.com');
  const pub = Buffer.from(vapid.publicKey, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('subscriptions must point at a real push service', () => {
  assert.ok(isValidSubscription(fakeSubscription('web.push.apple.com').sub));
  assert.ok(!isValidSubscription(fakeSubscription('evil.example.com').sub));
  assert.ok(!isValidSubscription({ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'short', auth: 'x' } }));
});

test('sendPush reports dead subscriptions', async () => {
  const { sub } = fakeSubscription();
  const r = await sendPush(sub, { title: 'x' }, generateVapidKeys(), { fetch: async () => new Response(null, { status: 410 }) });
  assert.deepEqual(r, { ok: false, status: 410, gone: true });
});

test('mergeConfig keeps settings per device and cleans input', () => {
  const me = fakeSubscription().sub;
  const friend = fakeSubscription('web.push.apple.com').sub;
  let cfg = mergeConfig(null, { city: 'Karlsruhe', lang: 'tr', stores: ['lidl', 'nope'], watch: ['Nutella', 'x', 'Nutella'], rules: { watch: 1, deals: 0 }, subscription: me, label: 'iPad' });
  cfg = mergeConfig(cfg, { city: 'Stuttgart', stores: ['rossmann'], watch: ['Nivea'], subscription: friend });
  assert.equal(cfg.devices.length, 2);
  const [a, b] = cfg.devices;
  assert.deepEqual([a.city, a.lang, a.stores, a.watch, a.label], ['Karlsruhe', 'tr', ['lidl'], ['Nutella'], 'iPad']);
  assert.deepEqual(a.rules, { watch: true, deals: false, brochures: false });
  assert.deepEqual([b.city, b.stores, b.watch], ['Stuttgart', ['rossmann'], ['Nivea']]);

  // Updating one device leaves the other alone; unknown fields keep their old value.
  cfg = mergeConfig(cfg, { watch: ['Kaffee'], city: '<b>', subscription: me });
  assert.deepEqual(cfg.devices.find((d) => d.endpoint === me.endpoint).watch, ['Kaffee']);
  assert.equal(cfg.devices.find((d) => d.endpoint === me.endpoint).city, 'Karlsruhe');
  assert.deepEqual(cfg.devices.find((d) => d.endpoint === friend.endpoint).watch, ['Nivea']);

  cfg = mergeConfig(cfg, { subscription: friend, unsubscribe: true });
  assert.deepEqual(cfg.devices.map((d) => d.endpoint), [me.endpoint]);
  assert.throws(() => mergeConfig(cfg, { watch: ['x'] }), ConfigError);
});

test('mergeConfig refuses more than MAX_DEVICES devices', () => {
  let cfg = null;
  for (let i = 0; i < MAX_DEVICES; i++) cfg = mergeConfig(cfg, { subscription: fakeSubscription().sub });
  assert.throws(() => mergeConfig(cfg, { subscription: fakeSubscription().sub }), /too_many_devices/);
});

test('normalizeConfig gives every device of an old shared config its own copy', () => {
  const { sub } = fakeSubscription();
  const cfg = normalizeConfig({ v: 1, city: 'Karlsruhe', lang: 'tr', stores: ['dm'], watch: ['Nutella'], rules: { watch: true, deals: false, brochures: true }, devices: [{ ...sub, at: 1 }] });
  assert.equal(cfg.v, 2);
  assert.deepEqual([cfg.devices[0].city, cfg.devices[0].watch, cfg.devices[0].rules.deals], ['Karlsruhe', ['Nutella'], false]);
});

// ---------------------------------------------------------------- deals

const NOW = Date.UTC(2026, 11, 4, 6);
const DAY = 24 * 60 * 60 * 1000;
const o = (id, over = {}) => ({ id, retailer: 'lidl', retailerName: 'Lidl', title: `Item ${id}`, price: 1, oldPrice: 2, discountPct: 50, oldPriceIsUVP: false, conditions: [], validFrom: NOW - DAY, validUntil: NOW + 2 * DAY, ...over });

test('dealScore discounts RRP savings, online-only and app-only offers', () => {
  assert.equal(dealScore(o('a')), 50);
  assert.equal(dealScore(o('b', { oldPriceIsUVP: true })), 30);
  assert.equal(dealScore(o('c', { conditions: ['Nur online'] })), 20);
  assert.equal(dealScore(o('d', { conditions: ['Mit Lidl Plus'] })), 43);
  assert.equal(dealScore(o('e', { discountPct: null, oldPrice: null })), 0);
});

test('bestDeals ranks, caps per store and boosts watchlist matches', () => {
  const offers = [o('a', { discountPct: 20 }), o('b', { discountPct: 60 }), o('c', { discountPct: 40 }), o('d', { retailer: 'rewe', discountPct: 30 }), o('e', { discountPct: 10 })];
  const top = bestDeals(offers, { perStore: 2, minScore: 15, now: NOW, boost: new Set(['a']) });
  assert.deepEqual(top.map((x) => x.id), ['b', 'a', 'd']);
  assert.ok(matchesKeyword({ title: 'Hähnchen-Brustfilet' }, 'hahnchen') === false);
  assert.ok(matchesKeyword({ title: 'Hähnchen-Brustfilet' }, 'Hähnchen'));
  assert.ok(matchesKeyword({ title: 'Haehnchen' }, 'hähnchen'));
});

// ---------------------------------------------------------------- notification plan

const data = () => ({
  stores: {
    lidl: {
      offers: [o('l1', { title: 'Heizkissen', discountPct: 71 }), o('l2', { title: 'Nutella 450 g', discountPct: 10 }), o('l3', { discountPct: 5 })],
      brochures: [{ id: 'b1', title: 'LIDL LOHNT SICH', validFrom: NOW - DAY, validUntil: NOW + DAY }],
    },
    rewe: { offers: [o('r1', { retailer: 'rewe', title: 'Kaffee', discountPct: 35 })], brochures: [] },
  },
  searches: { Nutella: [o('s1', { retailer: 'rewe', title: 'Nutella', price: 2.49, discountPct: 38 })] },
});
const config = { city: 'Karlsruhe', lang: 'de', stores: ['lidl', 'rewe'], watch: ['Nutella'], rules: { watch: true, deals: true, brochures: true }, devices: [] };

test('first run: watchlist and deals are sent, existing leaflets only remembered', () => {
  const { messages, state } = planNotifications(data(), config, null, { now: NOW });
  assert.deepEqual(messages.map((m) => m.tag), ['watch', 'deals']);
  assert.match(messages[0].body, /Nutella: REWE, 2,49 € \(−38 %\)/);
  assert.match(messages[0].body, /Nutella 450 g: Lidl/);
  assert.match(messages[1].body, /Heizkissen: Lidl, 1,00 € \(−71 %\)/);
  assert.match(messages[1].body, /Kaffee: REWE/);
  assert.ok('b:b1' in state.sent);
});

test('later runs only send what is new', () => {
  const first = planNotifications(data(), config, null, { now: NOW });
  const d = data();
  d.stores.lidl.brochures.push({ id: 'b2', title: 'Nächste Woche', validFrom: NOW + 3 * DAY, validUntil: NOW + 9 * DAY });
  const { messages } = planNotifications(d, config, first.state, { now: NOW + DAY });
  assert.deepEqual(messages.map((m) => m.tag), ['brochures']);
  assert.match(messages[0].body, /Lidl: Nächste Woche, ab /);
  assert.equal(messages[0].url, '/#/store/lidl');
  assert.equal(planNotifications(data(), config, first.state, { now: NOW + DAY, force: true }).messages.length, 3);
});

test('rules switch kinds of notifications off', () => {
  const { messages } = planNotifications(data(), { ...config, rules: { watch: false, deals: true, brochures: false } }, null, { now: NOW });
  assert.deepEqual(messages.map((m) => m.tag), ['deals']);
});

// ---------------------------------------------------------------- endpoints

let server;
let base;
let stored = null;
const pushed = [];
const vapid = { ...generateVapidKeys(), subject: 'mailto:test@example.com' };

before(async () => {
  server = createApp({
    vapid,
    notifyToken: 'sesame',
    configStore: { read: async () => stored, write: async (c) => { stored = c; } },
    fetch: async (url, init) => { pushed.push({ url, init }); return new Response(null, { status: 201 }); },
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

test('push key is public, config and test need the token', async () => {
  const key = await (await fetch(`${base}/api/push/key`)).json();
  assert.deepEqual(key, { enabled: true, publicKey: vapid.publicKey });

  const { sub, ua, auth } = fakeSubscription();
  assert.equal((await post('/api/push/config', { token: 'nope', subscription: sub })).status, 401);
  assert.equal((await post('/api/push/config', { token: 'sesame', watch: ['x'] })).status, 400);
  const ok = await post('/api/push/config', { token: 'sesame', subscription: sub, watch: ['Nutella'], stores: ['lidl'] });
  assert.deepEqual(ok.body, { ok: true, devices: 1 });
  assert.deepEqual(stored.devices[0].watch, ['Nutella']);

  assert.equal((await post('/api/push/test', { token: 'sesame', subscription: { ...sub, endpoint: 'https://evil.example.com/x' } })).status, 400);
  const t = await post('/api/push/test', { token: 'sesame', subscription: sub, text: 'Hi' });
  assert.equal(t.status, 200);
  const sent = pushed.at(-1);
  assert.equal(sent.url, sub.endpoint);
  assert.equal(JSON.parse(decrypt(Buffer.from(sent.init.body), ua, auth)).body, 'Hi');
});

test('push endpoints say so when the server is not set up', async () => {
  const bare = createApp({});
  await new Promise((r) => bare.listen(0, r));
  const u = `http://localhost:${bare.address().port}`;
  assert.deepEqual(await (await fetch(`${u}/api/push/key`)).json(), { enabled: false, publicKey: null });
  const r = await fetch(`${u}/api/push/config`, { method: 'POST', body: '{}' });
  assert.equal(r.status, 503);
  bare.close();
});

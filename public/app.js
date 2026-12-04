import { t, setLang, getLang, detectLang, locale, LANGS } from './i18n.js';
import { bestDeals, matchesKeyword, fold } from './deals.js';

// ---------------------------------------------------------------- storage

const LS = {
  get(key, fallback) {
    try { const v = localStorage.getItem(`pr.${key}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(`pr.${key}`, JSON.stringify(value)); } catch { /* storage full or blocked */ }
  },
  del(key) { try { localStorage.removeItem(`pr.${key}`); } catch { /* ignore */ } },
};

const FRESH_MS = 15 * 60 * 1000;

const state = {
  retailers: [],
  byId: new Map(),
  defaultCity: 'Karlsruhe',
  city: LS.get('city', null),
  stores: LS.get('stores', null), // ids, null = defaults
  watch: LS.get('watch', []),
  list: LS.get('list', []),
  offers: new Map(), // id → offer, for the detail sheet
};

const city = () => state.city || state.defaultCity;
const enabledStores = () => state.retailers.filter((r) => (state.stores ?? state.retailers.filter((x) => x.default).map((x) => x.id)).includes(r.id));

// ---------------------------------------------------------------- dom helpers

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'style' && typeof v === 'object') for (const [prop, val] of Object.entries(v)) node.style.setProperty(prop, val);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node && typeof v !== 'string') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** replaceChildren that skips null/false/'' (optional pieces of a view). */
function put(node, ...children) {
  node.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false && c !== ''));
  scheduleTranslate();
}

// ---------------------------------------------------------------- translation of German product texts
//
// Elements made with tx() carry their German original in data-tx. After each
// render, scheduleTranslate() collects the ones we have no translation for
// yet, asks the server (DeepL) once, and fills them in. Translations are kept
// in localStorage so each text is only ever translated once per phone.

const TX_MAX = 5000;
let txCache = null;
let txTimer = null;
const txInflight = new Set();

const translating = () => state.translate && getLang() !== 'de' && LS.get('translateNames', true) && !state.txOff;

function txStore() {
  const lang = getLang();
  if (txCache?.lang !== lang) txCache = { lang, map: new Map(Object.entries(LS.get(`tx.${lang}`, {}))) };
  return txCache.map;
}

function txSave() {
  const map = txStore();
  while (map.size > TX_MAX) map.delete(map.keys().next().value);
  LS.set(`tx.${txCache.lang}`, Object.fromEntries(map));
}

/** Translated text if we have it, else the German original. */
const txText = (de) => (de && translating() ? txStore().get(de) ?? de : de);

/** An element showing a German product text, translated when possible. */
function tx(tag, attrs, de) {
  return h(tag, { ...attrs, 'data-tx': de, lang: translating() && txStore().has(de) ? getLang() : 'de' }, txText(de));
}

function scheduleTranslate() {
  if (!translating() || txTimer) return;
  txTimer = setTimeout(runTranslate, 60);
}

async function runTranslate() {
  txTimer = null;
  const map = txStore();
  const lang = txCache.lang;
  const nodes = [...document.querySelectorAll('[data-tx]')];
  const missing = [...new Set(nodes.map((n) => n.dataset.tx))].filter((d) => d && !map.has(d) && !txInflight.has(d));
  for (let i = 0; i < missing.length; i += 50) {
    const batch = missing.slice(i, i + 50);
    batch.forEach((d) => txInflight.add(d));
    try {
      const { translations } = await postJson('/api/translate', { texts: batch, to: lang });
      for (const [de, out] of Object.entries(translations)) map.set(de, out);
      txSave();
    } catch (err) {
      // Not set up, out of quota or offline: keep the German names for this session.
      if (['translate_not_configured', 'quota_exceeded', 'bad_key'].includes(err.code)) state.txOff = true;
      break;
    } finally {
      batch.forEach((d) => txInflight.delete(d));
    }
  }
  if (getLang() !== lang) return;
  for (const n of document.querySelectorAll('[data-tx]')) {
    const out = map.get(n.dataset.tx);
    if (out && n.textContent !== out) { n.textContent = out; n.lang = lang; }
  }
  for (const n of document.querySelectorAll('[data-tx-orig]')) n.hidden = !map.has(n.dataset.txOrig) || map.get(n.dataset.txOrig) === n.dataset.txOrig;
}

/** The German original under a translated name (useful in the shop, where labels are German). */
function txOriginal(de, attrs = {}) {
  if (!translating()) return null;
  const known = txStore().get(de);
  return h('span', { ...attrs, class: `orig ${attrs.class ?? ''}`, 'data-tx-orig': de, lang: 'de', hidden: !known || known === de }, de);
}

const view = document.getElementById('view');
const sheet = document.getElementById('sheet');

// ---------------------------------------------------------------- formatting

const priceFmt = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n) => `${priceFmt.format(n)} €`;

// Offers are valid in German shop hours, so dates are shown in German time.
const TZ = 'Europe/Berlin';

function dayLabel(ms) {
  return new Intl.DateTimeFormat(locale(), { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: TZ }).format(new Date(ms));
}

const berlinDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(ms));
const sameDay = (a, b) => berlinDay(a) === berlinDay(b);

function validity(item, now = Date.now()) {
  if (item.validFrom && item.validFrom > now) return { text: t('validFrom', { d: dayLabel(item.validFrom) }), kind: 'upcoming' };
  if (item.validUntil && sameDay(item.validUntil, now)) return { text: t('lastDay'), kind: 'last' };
  if (item.validUntil) return { text: t('validUntil', { d: dayLabel(item.validUntil) }), kind: 'current' };
  return { text: '', kind: 'current' };
}

function storeTag(retailerId, name, small = false) {
  const r = state.byId.get(retailerId);
  return h('span', {
    class: `storetag${small ? ' small' : ''}`,
    style: r ? { '--store': r.color, '--store-ink': r.ink } : null,
  }, r?.name ?? name ?? '?');
}

function priceSticker(o, big = false) {
  if (o.price == null) return h('span', { class: `sticker${big ? ' big' : ''} empty` }, '–');
  const [euros, cents] = priceFmt.format(o.price).split(',');
  return h('span', { class: `sticker${big ? ' big' : ''}` },
    o.priceFrom ? h('small', {}, t('from')) : null,
    h('span', { class: 'eur' }, euros),
    h('span', { class: 'ct' }, `,${cents}`),
  );
}

// ---------------------------------------------------------------- data

async function getJson(url) {
  const r = await fetch(url);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body.error || `http_${r.status}`); e.code = body.error; throw e; }
  return body;
}

const memo = new Map();

/** Cached fetch: memory → localStorage (if fresh) → network; falls back to stale data offline. */
function cached(key, url, merge = null) {
  // An installed app can stay open for days; don't keep serving old answers.
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.p;
  const saved = LS.get(`c.${key}`, null);
  const p = (async () => {
    if (saved && Date.now() - saved.at < FRESH_MS) return { data: saved.data };
    try {
      let data = await getJson(url);
      if (merge && saved) data = merge(data, saved.data);
      LS.set(`c.${key}`, { at: Date.now(), data });
      return { data };
    } catch (err) {
      if (saved && err.code == null) return { data: saved.data, staleAt: saved.at };
      memo.delete(key);
      throw err;
    }
  })();
  memo.set(key, { p, at: Date.now() });
  return p;
}

/** Keeps offers from earlier visits that are still valid, after the current ones. */
function mergeOffers(fresh, old) {
  const now = Date.now();
  const ids = new Set(fresh.offers.map((o) => o.id));
  const keep = (old.offers ?? []).filter((o) => !ids.has(o.id) && (!o.validUntil || o.validUntil > now));
  return { ...fresh, offers: [...fresh.offers, ...keep].slice(0, 150) };
}

const loadStore = (id) => cached(`store.${fold(city())}.${id}`, `/api/store?id=${encodeURIComponent(id)}&city=${encodeURIComponent(city())}`, mergeOffers);
const loadSearch = (q) => cached(`search.${fold(city())}.${getLang()}.${fold(q)}`, `/api/search?q=${encodeURIComponent(q)}&city=${encodeURIComponent(city())}&lang=${getLang()}`);

function forgetCache() {
  memo.clear();
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const k = localStorage.key(i);
    if (k?.startsWith('pr.c.')) localStorage.removeItem(k);
  }
}

function remember(offers) { for (const o of offers) state.offers.set(o.id, o); return offers; }

/** Offers for a keyword: kaufDA's keyword page plus matches among the store highlights we already have. */
async function findOffers(q, storeIds) {
  const [search, ...stores] = await Promise.allSettled([loadSearch(q), ...storeIds.map(loadStore)]);
  // The server may have turned "süt" into "Milch"; match the store offers on the German word.
  const searchedAs = search.status === 'fulfilled' ? search.value.data.searchedAs ?? q : q;
  const local = stores.flatMap((s) => (s.status === 'fulfilled' ? s.value.data.offers : []))
    .filter((o) => matchesKeyword(o, searchedAs) || matchesKeyword(o, q));
  const remote = search.status === 'fulfilled' ? search.value.data.offers : [];
  // The same product often appears in two leaflets of one store; show it once.
  const seen = new Set();
  const key = (o) => `${o.retailer}|${fold(o.title)}|${o.price}`;
  const all = [...remote, ...local].filter((o) => (seen.has(o.id) || seen.has(key(o)) ? false : (seen.add(o.id), seen.add(key(o)))));
  return {
    offers: remember(all),
    searchedAs,
    known: search.status === 'fulfilled' ? search.value.data.found : true,
    failed: search.status === 'rejected' && local.length === 0,
  };
}

// ---------------------------------------------------------------- shopping list

const onList = (id) => state.list.some((i) => i.id === id);

function toggleList(o) {
  if (onList(o.id)) state.list = state.list.filter((i) => i.id !== o.id);
  else {
    state.list.push({
      id: o.id, retailer: o.retailer, retailerName: o.retailerName, title: o.title, brand: o.brand,
      price: o.price, priceFrom: o.priceFrom, basePrice: o.basePrice, validUntil: o.validUntil,
      validFrom: o.validFrom, image: o.image, url: o.url, page: o.page, done: false,
    });
  }
  LS.set('list', state.list);
  for (const b of document.querySelectorAll(`[data-add="${CSS.escape(o.id)}"]`)) syncAddButton(b, o.id);
}

function syncAddButton(btn, id) {
  const on = onList(id);
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', on ? t('onList') : t('addToList'));
  btn.textContent = on ? '✓' : '+';
}

// ---------------------------------------------------------------- components

function offerCard(o) {
  const v = validity(o);
  const add = h('button', {
    type: 'button', class: 'add', 'data-add': o.id,
    onclick: (e) => { e.stopPropagation(); toggleList(o); },
  });
  syncAddButton(add, o.id);
  return h('article', {
    class: 'offer', tabindex: '0', role: 'button', 'aria-label': `${o.title}, ${o.price != null ? money(o.price) : ''}`,
    onclick: () => openOffer(o),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openOffer(o); } },
  },
  h('div', { class: 'ph' },
    o.image ? h('img', { src: o.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
    o.discountPct >= 5 ? h('span', { class: 'pct' }, `−${o.discountPct} %`) : null,
  ),
  h('div', { class: 'body' },
    storeTag(o.retailer, o.retailerName, true),
    tx('h3', { class: 'title' }, o.title),
    o.brand ? h('p', { class: 'brand' }, o.brand) : null,
    h('div', { class: 'pricerow' },
      priceSticker(o),
      o.oldPrice ? h('s', { class: 'old' }, `${o.oldPriceIsUVP ? `${t('uvp')} ` : ''}${priceFmt.format(o.oldPrice)}`) : null,
    ),
    o.conditions?.[0] ? tx('p', { class: 'cond' }, o.conditions[0]) : null,
    h('p', { class: `valid ${v.kind}` }, v.text),
  ),
  add);
}

function brochureCard(b, retailerId) {
  const v = validity(b);
  return h('a', { class: 'brochure', href: b.url, target: '_blank', rel: 'noopener' },
    h('div', { class: 'cover' },
      b.cover ? h('img', { src: b.cover, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null,
      v.kind === 'upcoming' ? h('span', { class: 'flag' }, t('upcoming')) : null,
    ),
    storeTag(retailerId, null, true),
    tx('p', { class: 'btitle' }, b.title),
    h('p', { class: `valid ${v.kind}` }, v.text),
    h('p', { class: 'pages' }, b.kind === 'collection' ? t('brochureCollection') : t('brochurePages', { n: b.pageCount ?? '?' })),
  );
}

function errorBox(message, onRetry) {
  return h('div', { class: 'notice error' }, h('p', {}, message),
    onRetry ? h('button', { type: 'button', class: 'link', onclick: onRetry }, t('retry')) : null);
}

function storeError(err, r) {
  return err.code === 'store_not_found_in_city'
    ? t('storeNotInCity', { store: r.name, city: city() })
    : t('errorStore', { store: r.name });
}

const loadingLine = () => h('p', { class: 'loading' }, t('loading'));

function openOffer(o) {
  const v = validity(o);
  const add = h('button', { type: 'button', class: 'primary', onclick: () => { toggleList(o); label(); } });
  const label = () => { add.textContent = onList(o.id) ? `✓ ${t('onList')}` : `+ ${t('addToList')}`; };
  label();
  put(sheet, h('form', { method: 'dialog', class: 'sheet-inner' },
    h('button', { class: 'close', 'aria-label': t('back') }, '×'),
    o.imageLarge || o.image ? h('img', { class: 'hero', src: o.imageLarge || o.image, alt: '', referrerpolicy: 'no-referrer' }) : null,
    storeTag(o.retailer, o.retailerName),
    tx('h2', {}, o.title),
    txOriginal(o.title, { class: 'block' }),
    o.brand ? h('p', { class: 'brand' }, o.brand) : null,
    h('div', { class: 'pricerow' },
      priceSticker(o, true),
      h('div', { class: 'pricemeta' },
        o.oldPrice ? h('p', {}, h('s', {}, `${o.oldPriceIsUVP ? t('uvp') : t('insteadOf')} ${money(o.oldPrice)}`),
          o.discountPct ? h('b', { class: 'pct inline' }, ` −${o.discountPct} %`) : null) : null,
        o.basePrice ? h('p', { class: 'base' }, o.basePrice) : null,
      ),
    ),
    o.conditions?.length ? h('ul', { class: 'conds' }, o.conditions.map((c) => tx('li', {}, c))) : null,
    o.description ? tx('p', { class: 'desc' }, o.description) : null,
    h('p', { class: `valid ${v.kind}` }, v.text),
    h('div', { class: 'actions' },
      add,
      o.url ? h('a', { class: 'secondary', href: o.url, target: '_blank', rel: 'noopener' },
        t('openBrochure'), o.page ? ` (${t('page', { n: o.page })})` : '') : null,
    ),
  ));
  sheet.showModal();
  scheduleTranslate();
}

sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

// ---------------------------------------------------------------- notifications

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pushRules = () => ({ watch: true, deals: true, brochures: true, ...LS.get('pushRules', {}) });

function deviceLabel() {
  const ua = navigator.userAgent;
  return (ua.match(/iPad|iPhone|Android|Macintosh|Windows|Linux/) ?? ['Browser'])[0];
}

function b64ToBytes(b64) {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64.length % 4)) % 4));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || `http_${r.status}`); e.code = data.error; throw e; }
  return data;
}

function pushPayload(extra = {}) {
  return {
    token: LS.get('notifyToken', ''),
    city: city(),
    lang: getLang(),
    stores: enabledStores().map((r) => r.id),
    watch: state.watch,
    rules: pushRules(),
    label: deviceLabel(),
    ...extra,
  };
}

async function currentSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

async function enablePush(publicKey) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw Object.assign(new Error('denied'), { code: 'permission_denied' });
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription())
    ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await postJson('/api/push/config', pushPayload({ subscription: sub.toJSON() }));
  LS.set('pushOn', true);
  return sub;
}

async function disablePush() {
  const sub = await currentSubscription();
  if (sub) {
    await postJson('/api/push/config', pushPayload({ subscription: sub.toJSON(), unsubscribe: true })).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  LS.set('pushOn', false);
}

/** Sends changed settings (watchlist, stores, city …) to the notification job. Best effort. */
async function syncPush() {
  if (!LS.get('pushOn', false)) return;
  try {
    const sub = await currentSubscription();
    await postJson('/api/push/config', pushPayload(sub ? { subscription: sub.toJSON() } : {}));
  } catch { /* offline or not configured; next change will retry */ }
}

function pushSection() {
  const box = h('fieldset', { class: 'push' }, h('legend', {}, t('pushTitle')), loadingLine());
  const say = (msg, kind = '') => h('p', { class: `pushstatus ${kind}` }, msg);

  (async () => {
    if (!pushSupported()) return put(box, h('legend', {}, t('pushTitle')), say(isIOS() ? t('pushIOS') : t('pushUnsupported'), 'muted'));
    let key;
    try { key = await getJson('/api/push/key'); } catch { key = { enabled: false }; }
    if (!key.enabled) return put(box, h('legend', {}, t('pushTitle')), say(t('pushServerOff'), 'muted'));

    const token = h('input', { type: 'password', value: LS.get('notifyToken', ''), autocomplete: 'off', 'aria-label': t('pushToken') });
    const rules = pushRules();
    const ruleBoxes = ['watch', 'deals', 'brochures'].map((r) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', value: r, checked: rules[r] }), t(`pushRule_${r}`)));
    const status = say('');
    const toggle = h('button', { type: 'button', class: 'primary' });
    const test = h('button', { type: 'button', class: 'secondary' }, t('pushTest'));

    const saveLocal = () => {
      LS.set('notifyToken', token.value.trim());
      LS.set('pushRules', Object.fromEntries(ruleBoxes.map((l) => [l.querySelector('input').value, l.querySelector('input').checked])));
    };
    const fail = (err) => {
      const msg = { wrong_token: t('pushWrongToken'), permission_denied: t('pushDenied'), too_many_devices: t('pushFull') }[err.code] ?? t('pushError');
      put(status, msg); status.className = 'pushstatus error';
    };
    const draw = async () => {
      const on = LS.get('pushOn', false) && Boolean(await currentSubscription());
      toggle.textContent = on ? t('pushOff') : t('pushOn');
      test.hidden = !on;
      if (!status.textContent) { put(status, on ? t('pushActive') : t('pushHint')); status.className = 'pushstatus muted'; }
      return on;
    };

    toggle.addEventListener('click', async () => {
      saveLocal();
      toggle.disabled = true;
      put(status, '');
      try {
        if (await draw()) { await disablePush(); put(status, t('pushDisabled')); }
        else { await enablePush(key.publicKey); put(status, t('pushEnabled')); }
        status.className = 'pushstatus ok';
      } catch (err) { fail(err); }
      toggle.disabled = false;
      draw();
    });
    test.addEventListener('click', async () => {
      saveLocal();
      try {
        const sub = await currentSubscription();
        await postJson('/api/push/test', { token: LS.get('notifyToken', ''), subscription: sub.toJSON(), text: t('pushTestText') });
        put(status, t('pushTestSent')); status.className = 'pushstatus ok';
      } catch (err) { fail(err); }
    });
    for (const l of ruleBoxes) l.querySelector('input').addEventListener('change', () => { saveLocal(); syncPush(); });

    put(box,
      h('legend', {}, t('pushTitle')),
      h('label', { class: 'field' }, h('span', { class: 'sub' }, t('pushToken')), token, h('small', {}, t('pushTokenHint'))),
      h('div', { class: 'checks' }, ruleBoxes),
      h('div', { class: 'actions' }, toggle, test),
      status);
    draw();
  })();
  return box;
}

// ---------------------------------------------------------------- views

function viewHome() {
  const stores = enabledStores();
  if (!stores.length) return [h('div', { class: 'notice' }, h('p', {}, t('noStores')), h('a', { href: '#/settings' }, t('settings')))];

  // --- watchlist
  const watchList = h('div', { class: 'watchlist' });
  const input = h('input', { type: 'search', name: 'q', placeholder: t('watchPlaceholder'), 'aria-label': t('watchAdd'), autocomplete: 'off', enterkeyhint: 'done' });
  const form = h('form', {
    class: 'inline-form',
    onsubmit: async (e) => {
      e.preventDefault();
      const typed = input.value.trim();
      if (typed.length < 2) return;
      input.value = '';
      // "süt" is saved as "Milch", the word kaufDA and the leaflets use.
      let q = typed;
      if (getLang() !== 'de' && state.translate) {
        try { q = (await loadSearch(typed)).data.searchedAs || typed; } catch { /* keep what was typed */ }
      }
      if (!state.watch.some((w) => fold(w) === fold(q))) { state.watch.push(q); LS.set('watch', state.watch); syncPush(); }
      renderWatch();
    },
  }, input, h('button', { type: 'submit' }, t('watchAdd')));

  const watchHits = new Set(); // offer ids that match the watchlist
  let watchDone = [];

  function renderWatch() {
    watchDone = [];
    put(watchList, ...state.watch.map((q) => {
      const rail = h('div', { class: 'rail' }, loadingLine());
      const count = h('span', { class: 'count' });
      const row = h('div', { class: 'watchrow' },
        h('div', { class: 'watchhead' },
          h('span', { class: 'kw' }, tx('span', {}, q),
            h('button', {
              type: 'button', class: 'x', 'aria-label': t('remove', { q }),
              onclick: () => { state.watch = state.watch.filter((w) => w !== q); LS.set('watch', state.watch); row.remove(); syncPush(); },
            }, '×')),
          count),
        rail);
      const ids = stores.map((r) => r.id);
      watchDone.push(findOffers(q, ids).then(({ offers, known, failed }) => {
        const mine = offers.filter((o) => ids.includes(o.retailer))
          .sort((a, b) => (a.validFrom > Date.now()) - (b.validFrom > Date.now()) || (a.price ?? 1e9) - (b.price ?? 1e9));
        count.textContent = mine.length ? String(mine.length) : '';
        if (failed) put(rail, errorBox(t('errorStore', { store: 'kaufDA' })));
        else if (mine.length) put(rail, ...mine.map(offerCard));
        else put(rail, h('p', { class: 'muted' }, known ? t('watchNone') : t('watchUnknown', { q })));
        for (const o of mine) watchHits.add(o.id);
        return mine;
      }));
      return row;
    }));
  }
  renderWatch();

  // --- leaflets + per-store highlights
  const brochureRail = h('div', { class: 'rail covers' }, loadingLine());
  const brochureByStore = new Map();
  const blocks = stores.map((r) => {
    const box = h('div', { class: 'grid' }, loadingLine());
    const more = h('a', { class: 'more', href: `#/store/${r.id}` });
    const section = h('section', { class: 'storeblock' },
      h('header', {}, h('a', { href: `#/store/${r.id}`, class: 'storehead' }, storeTag(r.id)), more),
      box);
    const fill = () => loadStore(r.id).then(({ data, staleAt }) => {
      remember(data.offers);
      brochureByStore.set(r.id, data.brochures);
      more.textContent = t('showAll', { n: data.offers.length });
      put(box, 
        staleAt ? h('p', { class: 'muted small' }, t('errorStale', { t: dayLabel(staleAt) })) : '',
        ...data.offers.slice(0, 4).map(offerCard),
      );
    }).catch((err) => {
      brochureByStore.set(r.id, []);
      put(box, errorBox(storeError(err, r), () => { put(box, loadingLine()); fill().then(drawBrochures); }));
    });
    return { section, done: fill() };
  });

  function drawBrochures() {
    const all = stores.flatMap((r) => (brochureByStore.get(r.id) ?? []).map((b) => ({ b, r })));
    const now = Date.now();
    // Current leaflets first (ending soonest first), then the ones coming next week.
    all.sort((x, y) => (x.b.validFrom > now) - (y.b.validFrom > now) || (x.b.validUntil ?? 0) - (y.b.validUntil ?? 0));
    put(brochureRail, ...all.map(({ b, r }) => brochureCard(b, r.id)));
  }
  Promise.allSettled(blocks.map((b) => b.done)).then(drawBrochures);

  // --- top deals across all chosen stores (and watchlist matches)
  const topRail = h('div', { class: 'rail' }, loadingLine());
  Promise.allSettled(blocks.map((b) => b.done)).then(async () => {
    const watchOffers = (await Promise.allSettled(watchDone)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    const storeOffers = (await Promise.allSettled(stores.map((r) => loadStore(r.id))))
      .flatMap((r) => (r.status === 'fulfilled' ? r.value.data.offers : []));
    const top = bestDeals([...watchOffers, ...storeOffers], { boost: watchHits });
    if (top.length) put(topRail, ...top.map(offerCard));
    else put(topRail, h('p', { class: 'muted' }, t('topNone')));
  });

  return [
    h('section', { class: 'top' },
      h('div', { class: 'sectionhead' }, h('h2', {}, t('topTitle')), h('span', { class: 'muted small' }, t('topHint'))),
      topRail),
    h('section', { class: 'watch' },
      h('h2', {}, t('watchTitle')),
      state.watch.length ? null : h('p', { class: 'muted' }, t('watchHint')),
      form,
      watchList),
    h('section', {}, h('h2', {}, t('brochures')), brochureRail),
    ...blocks.map((b) => b.section),
    h('p', { class: 'source' }, t('source')),
  ];
}

function viewStore(id) {
  const r = state.byId.get(id);
  if (!r) { location.hash = '#/'; return []; }
  const body = h('div', {}, loadingLine());
  let sort = 'default';
  let cat = null;

  const fill = () => loadStore(id).then(({ data, staleAt }) => {
    remember(data.offers);
    const cats = [...new Set(data.offers.map((o) => o.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
    const grid = h('div', { class: 'grid' });
    const drawGrid = () => {
      let list = data.offers.filter((o) => !cat || o.category === cat);
      if (sort === 'price') list = [...list].sort((a, b) => (a.price ?? 1e9) - (b.price ?? 1e9));
      if (sort === 'discount') list = [...list].sort((a, b) => (b.discountPct ?? -1) - (a.discountPct ?? -1));
      put(grid, ...list.map(offerCard));
    };
    const chips = h('div', { class: 'chips', role: 'group' },
      [null, ...cats].map((c) => h('button', {
        type: 'button', class: `chip${c === cat ? ' on' : ''}`, 'aria-pressed': String(c === cat),
        onclick: (e) => {
          cat = c;
          for (const b of chips.children) { b.classList.toggle('on', b === e.currentTarget); b.setAttribute('aria-pressed', String(b === e.currentTarget)); }
          drawGrid();
        },
      }, c ? tx('span', {}, c) : t('allCategories'))));
    const select = h('select', { 'aria-label': t('sortLabel'), onchange: (e) => { sort = e.target.value; drawGrid(); } },
      h('option', { value: 'default' }, t('sortDefault')),
      h('option', { value: 'price' }, t('sortPrice')),
      h('option', { value: 'discount' }, t('sortDiscount')));
    drawGrid();
    put(body, 
      staleAt ? h('p', { class: 'muted small' }, t('errorStale', { t: dayLabel(staleAt) })) : '',
      h('section', {}, h('h2', {}, t('brochures')),
        h('div', { class: 'rail covers' }, data.brochures.map((b) => brochureCard(b, id)))),
      h('section', {},
        h('div', { class: 'sectionhead' }, h('h2', {}, t('highlights')), select),
        cats.length > 1 ? chips : null,
        grid,
        data.totalOffers > data.offers.length
          ? h('p', { class: 'muted small' }, t('shownOf', { shown: data.offers.length, total: data.totalOffers }))
          : null),
      h('p', { class: 'source' }, t('source')),
    );
  }).catch((err) => put(body, errorBox(storeError(err, r), () => { put(body, loadingLine()); memo.clear(); fill(); })));
  fill();

  return [
    h('div', { class: 'pagehead' },
      h('a', { href: '#/', class: 'back', 'aria-label': t('back') }, '‹'),
      h('h1', {}, storeTag(id))),
    body,
  ];
}

function viewSearch(q) {
  const input = h('input', { type: 'search', value: q ?? '', placeholder: t('searchPlaceholder'), 'aria-label': t('tabSearch'), autocomplete: 'off', enterkeyhint: 'search' });
  const results = h('div', {});
  const form = h('form', {
    class: 'inline-form big',
    onsubmit: (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (v.length >= 2) location.hash = `#/search?q=${encodeURIComponent(v)}`;
    },
  }, input, h('button', { type: 'submit' }, t('tabSearch')));

  if (!q) {
    put(results, h('p', { class: 'muted' }, t('searchHint', { city: city() })));
    setTimeout(() => input.focus(), 0);
  } else {
    put(results, loadingLine());
    const ids = enabledStores().map((r) => r.id);
    let showOthers = LS.get('showOthers', false);
    findOffers(q, ids).then(({ offers, failed, searchedAs }) => {
      if (failed) return put(results, errorBox(t('errorStore', { store: 'kaufDA' })));
      const asNote = searchedAs && fold(searchedAs) !== fold(q) ? h('p', { class: 'muted small' }, t('searchedAs', { q: searchedAs })) : null;
      const draw = () => {
        const mine = offers.filter((o) => ids.includes(o.retailer));
        const other = offers.filter((o) => !ids.includes(o.retailer));
        const shown = showOthers ? [...mine, ...other] : mine;
        const toggle = other.length ? h('label', { class: 'toggle' },
          h('input', { type: 'checkbox', checked: showOthers, onchange: (e) => { showOthers = e.target.checked; LS.set('showOthers', showOthers); draw(); } }),
          t('otherStores')) : null;
        put(results,
          asNote,
          toggle,
          shown.length
            ? h('div', { class: 'grid' }, shown.sort((a, b) => (a.price ?? 1e9) - (b.price ?? 1e9)).map(offerCard))
            : h('p', { class: 'muted' }, t('searchNothing', { q, city: city() })),
          !showOthers && other.length ? h('p', { class: 'muted small' }, t('hiddenOther', { n: other.length })) : null,
        );
      };
      draw();
    });
  }
  return [h('h1', { class: 'pagetitle' }, t('tabSearch')), form, results];
}

function viewList() {
  const wrap = h('div', {});
  const draw = () => {
    if (!state.list.length) return put(wrap, h('p', { class: 'muted' }, t('listEmpty')));
    const groups = new Map();
    for (const i of state.list) {
      if (!groups.has(i.retailer)) groups.set(i.retailer, []);
      groups.get(i.retailer).push(i);
    }
    const now = Date.now();
    put(wrap, 
      ...[...groups].map(([rid, items]) => {
        const sum = items.filter((i) => !i.done && i.price != null).reduce((s, i) => s + i.price, 0);
        return h('section', { class: 'listgroup' },
          h('header', {}, storeTag(rid, items[0].retailerName), h('span', { class: 'sum' }, t('listTotal', { sum: money(sum) }))),
          h('ul', {}, items.map((i) => {
            const expired = i.validUntil && i.validUntil < now;
            const v = validity(i);
            return h('li', { class: `${i.done ? 'done' : ''}${expired ? ' expired' : ''}` },
              h('label', {},
                h('input', { type: 'checkbox', checked: i.done, onchange: (e) => { i.done = e.target.checked; LS.set('list', state.list); draw(); } }),
                h('span', { class: 'what' }, tx('span', { class: 'name' }, i.title), txOriginal(i.title, { class: 'sub' }),
                  h('span', { class: 'sub' }, [i.brand, expired ? t('listExpired') : v.text].filter(Boolean).join(', '))),
              ),
              h('span', { class: 'p' }, i.price != null ? `${i.priceFrom ? `${t('from')} ` : ''}${money(i.price)}` : ''),
            );
          })));
      }),
      state.list.some((i) => i.done)
        ? h('button', { type: 'button', class: 'secondary', onclick: () => { state.list = state.list.filter((i) => !i.done); LS.set('list', state.list); draw(); } }, t('listClearDone'))
        : null,
    );
  };
  draw();
  return [h('h1', { class: 'pagetitle' }, t('tabList')), wrap];
}

function viewSettings() {
  const cityInput = h('input', { type: 'text', name: 'city', value: city(), autocomplete: 'address-level2', required: true, minlength: '2', maxlength: '40' });
  const chosen = new Set(enabledStores().map((r) => r.id));
  const storeBoxes = state.retailers.map((r) => h('label', { class: 'storepick' },
    h('input', { type: 'checkbox', value: r.id, checked: chosen.has(r.id) }),
    storeTag(r.id)));
  const txToggle = h('input', { type: 'checkbox', checked: LS.get('translateNames', true) });
  const langBoxes = LANGS.map((l) => h('label', { class: 'langpick' },
    h('input', { type: 'radio', name: 'lang', value: l, checked: getLang() === l }),
    { tr: 'Türkçe', de: 'Deutsch', en: 'English' }[l]));
  const form = h('form', {
    class: 'settings',
    onsubmit: (e) => {
      e.preventDefault();
      const newCity = cityInput.value.trim();
      if (newCity !== city()) { state.city = newCity; LS.set('city', newCity); forgetCache(); }
      state.stores = storeBoxes.map((l) => l.querySelector('input')).filter((i) => i.checked).map((i) => i.value);
      LS.set('stores', state.stores);
      const lang = langBoxes.map((l) => l.querySelector('input')).find((i) => i.checked)?.value;
      if (lang) { LS.set('lang', lang); setLang(lang); }
      LS.set('translateNames', txToggle.checked);
      syncPush();
      location.hash = '#/';
    },
  },
  h('label', { class: 'field' }, h('span', {}, t('city')), cityInput, h('small', {}, t('cityHint'))),
  h('fieldset', {}, h('legend', {}, t('stores')), h('div', { class: 'storepicks' }, storeBoxes)),
  h('fieldset', {}, h('legend', {}, t('language')), h('div', { class: 'langpicks' }, langBoxes),
    state.translate ? h('label', { class: 'check translate' }, txToggle, t('translateNames')) : null),
  h('button', { type: 'submit', class: 'primary' }, t('save')));
  return [h('h1', { class: 'pagetitle' }, t('settings')), form, pushSection()];
}

// ---------------------------------------------------------------- router

function route() {
  if (sheet.open) sheet.close();
  const [path, qs] = location.hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(qs ?? '');
  const parts = (path || '/').split('/').filter(Boolean);
  let nodes; let tab;
  switch (parts[0]) {
    case 'store': nodes = viewStore(parts[1]); tab = 'week'; break;
    case 'search': nodes = viewSearch(params.get('q')); tab = 'search'; break;
    case 'list': nodes = viewList(); tab = 'list'; break;
    case 'settings': nodes = viewSettings(); tab = null; break;
    default: nodes = viewHome(); tab = 'week';
  }
  put(view, ...nodes);
  document.getElementById('city').textContent = city();
  for (const a of document.querySelectorAll('.tabs a')) {
    const on = a.dataset.tab === tab;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  document.querySelector('.tabs [data-tab="week"] span').textContent = t('tabWeek');
  document.querySelector('.tabs [data-tab="search"] span').textContent = t('tabSearch');
  document.querySelector('.tabs [data-tab="list"] span').textContent = t('tabList');
  document.querySelector('.gear').setAttribute('aria-label', t('settings'));
  window.scrollTo(0, 0);
}

// Stores the app had before we started tracking this; anything newer that is
// on by default (e.g. EDEKA) gets switched on for people who chose their stores.
const STORES_BEFORE_TRACKING = ['lidl', 'aldi-sued', 'rewe', 'dm', 'rossmann', 'kaufland', 'penny', 'netto'];

function addNewDefaultStores() {
  if (!state.retailers.length) return;
  const seen = new Set(LS.get('seenStores', STORES_BEFORE_TRACKING));
  if (state.stores) {
    const added = state.retailers.filter((r) => r.default && !seen.has(r.id) && !state.stores.includes(r.id)).map((r) => r.id);
    if (added.length) {
      state.stores = [...state.stores, ...added];
      LS.set('stores', state.stores);
      syncPush();
    }
  }
  LS.set('seenStores', state.retailers.map((r) => r.id));
}

async function init() {
  setLang(LS.get('lang', null) ?? detectLang());
  try {
    const meta = await getJson('/api/retailers');
    LS.set('meta', meta);
    Object.assign(state, { retailers: meta.retailers, defaultCity: meta.defaultCity, translate: Boolean(meta.translate) });
  } catch {
    const meta = LS.get('meta', null);
    if (meta) Object.assign(state, { retailers: meta.retailers, defaultCity: meta.defaultCity, translate: Boolean(meta.translate) });
  }
  state.byId = new Map(state.retailers.map((r) => [r.id, r]));
  addNewDefaultStores();
  window.addEventListener('hashchange', route);
  route();
  // Coming back to an app that was left open: show this week's data, not last week's.
  let shownAt = Date.now();
  window.addEventListener('hashchange', () => { shownAt = Date.now(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - shownAt > FRESH_MS && !sheet.open) {
      shownAt = Date.now();
      route();
    }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

init();

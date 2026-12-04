// Decides what to notify about. Pure: give it the week's data, your settings
// and what was already sent; it returns the messages and the new state.
import { bestDeals, matchesKeyword, fold } from '../public/deals.js';
import { RETAILERS, RETAILER_BY_ID } from './retailers.js';

const TEXT = {
  de: {
    watchTitle: (n) => (n === 1 ? 'Beobachtet: 1 Angebot' : `Beobachtet: ${n} Angebote`),
    dealsTitle: 'Top-Angebote heute',
    brochureTitle: (n) => (n === 1 ? 'Neuer Prospekt' : `${n} neue Prospekte`),
    from: (d) => `ab ${d}`,
    until: (d) => `bis ${d}`,
    more: (n) => `+${n} weitere`,
  },
  en: {
    watchTitle: (n) => (n === 1 ? 'Watchlist: 1 offer' : `Watchlist: ${n} offers`),
    dealsTitle: 'Top deals today',
    brochureTitle: (n) => (n === 1 ? 'New leaflet' : `${n} new leaflets`),
    from: (d) => `from ${d}`,
    until: (d) => `until ${d}`,
    more: (n) => `+${n} more`,
  },
  tr: {
    watchTitle: (n) => `Takip listende ${n} indirim`,
    dealsTitle: 'Günün en iyi fırsatları',
    brochureTitle: (n) => (n === 1 ? 'Yeni broşür' : `${n} yeni broşür`),
    from: (d) => `${d} başlıyor`,
    until: (d) => `son gün ${d}`,
    more: (n) => `+${n} tane daha`,
  },
};

const LOCALE = { de: 'de-DE', en: 'en-GB', tr: 'tr-TR' };
const MAX_LINES = 4;
const KEEP_MS = 45 * 24 * 60 * 60 * 1000;
export const DEAL_MIN_SCORE = 30;

const price = (n) => `${new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;

function offerLine(o, titleOf) {
  const store = RETAILER_BY_ID.get(o.retailer)?.name ?? o.retailerName ?? '';
  const pct = o.discountPct ? ` (−${o.discountPct} %)` : '';
  return `${titleOf(o.title)}: ${store}, ${o.price != null ? price(o.price) : '?'}${pct}`;
}

function body(lines, tx) {
  const shown = lines.slice(0, MAX_LINES);
  if (lines.length > MAX_LINES) shown.push(tx.more(lines.length - MAX_LINES));
  return shown.join('\n');
}

export function selectedStores(config) {
  const ids = (config.stores ?? []).filter((id) => RETAILER_BY_ID.has(id));
  return ids.length ? ids : RETAILERS.filter((r) => r.default).map((r) => r.id);
}

/**
 * @param data   { stores: { [id]: { offers, brochures } }, searches: { [keyword]: offers[] } }
 * @param config the PUSH_CONFIG settings (see src/pushconfig.js)
 * @param state  { sent: { [key]: timestamp } } from the previous run, or null on the first run
 * @param titleOf translates a German product or leaflet title for the message text
 *
 * The result also lists the German `titles` the messages use, so a caller can
 * translate just those and plan again with `titleOf` (the plan is deterministic).
 */
export function planNotifications(data, config, state, { now = Date.now(), force = false, titleOf: translateTitle = (s) => s } = {}) {
  const titles = new Set();
  const titleOf = (s) => { titles.add(s); return translateTitle(s); };
  const tx = TEXT[config.lang] ?? TEXT.de;
  const day = (ms) => new Intl.DateTimeFormat(LOCALE[config.lang] ?? 'de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'Europe/Berlin' }).format(new Date(ms));
  const firstRun = !state;
  const sent = { ...(state?.sent ?? {}) };
  const isNew = (key) => force || !(key in sent);
  const mark = (key) => { sent[key] = now; };
  const rules = { watch: true, deals: true, brochures: true, ...(config.rules ?? {}) };

  const ids = selectedStores(config);
  const live = (o) => !o.validUntil || o.validUntil > now;
  const storeOffers = ids.flatMap((id) => data.stores[id]?.offers ?? []).filter(live);
  const messages = [];

  // The same product is often in two leaflets of one store, sometimes under
  // slightly different names ("Nutella Plant Based" / "Plant Based"); count it once.
  const seenProducts = [];
  const once = (o) => {
    const t = fold(o.title);
    const dup = seenProducts.some((x) => x.retailer === o.retailer && x.price === o.price && x.oldPrice === o.oldPrice
      && (x.t.includes(t) || t.includes(x.t)));
    if (!dup) seenProducts.push({ retailer: o.retailer, price: o.price, oldPrice: o.oldPrice, t });
    return !dup;
  };

  // 1. Watchlist matches
  const watchIds = new Set();
  if (rules.watch && config.watch?.length) {
    const lines = [];
    for (const kw of config.watch) {
      const candidates = [...(data.searches[kw] ?? []), ...storeOffers.filter((o) => matchesKeyword(o, kw))]
        .filter((o) => ids.includes(o.retailer) && live(o));
      for (const o of candidates) {
        if (watchIds.has(o.id) || !once(o)) continue;
        watchIds.add(o.id);
        if (isNew(`o:${o.id}`)) { lines.push(offerLine(o, titleOf)); mark(`o:${o.id}`); }
      }
    }
    if (lines.length) messages.push({ title: tx.watchTitle(lines.length), body: body(lines, tx), url: '/#/', tag: 'watch' });
  }

  // 2. Very good deals at the chosen stores
  if (rules.deals) {
    const top = bestDeals(storeOffers, { minScore: DEAL_MIN_SCORE, limit: 10, perStore: 2, now })
      .filter((o) => !watchIds.has(o.id) && once(o) && isNew(`o:${o.id}`))
      .slice(0, 3);
    for (const o of top) mark(`o:${o.id}`);
    if (top.length) messages.push({ title: tx.dealsTitle, body: top.map((o) => offerLine(o, titleOf)).join('\n'), url: '/#/', tag: 'deals' });
  }

  // 3. Leaflets we haven't seen before (on the first run, just remember them)
  if (rules.brochures) {
    const fresh = [];
    for (const id of ids) {
      for (const b of data.stores[id]?.brochures ?? []) {
        if (!isNew(`b:${b.id}`)) continue;
        mark(`b:${b.id}`);
        if (firstRun && !force) continue;
        fresh.push({ b, id });
      }
    }
    if (fresh.length) {
      const lines = fresh.map(({ b, id }) => {
        const when = b.validFrom && b.validFrom > now ? tx.from(day(b.validFrom)) : b.validUntil ? tx.until(day(b.validUntil)) : '';
        return `${RETAILER_BY_ID.get(id)?.name}: ${titleOf(b.title)}${when ? `, ${when}` : ''}`;
      });
      const single = new Set(fresh.map((f) => f.id)).size === 1 ? fresh[0].id : null;
      messages.push({ title: tx.brochureTitle(fresh.length), body: body(lines, tx), url: single ? `/#/store/${single}` : '/#/', tag: 'brochures' });
    }
  }

  for (const [k, ts] of Object.entries(sent)) if (now - ts > KEEP_MS) delete sent[k];
  return { messages, state: { sent }, titles: [...titles] };
}

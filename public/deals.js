// How good is an offer? Shared by the app (top deals on the home screen) and
// the daily notification job (scripts/notify.js), so both agree.

/**
 * A score of roughly "percent saved", adjusted for how believable and how
 * usable the saving is. 0 means "nothing special".
 */
export function dealScore(o, now = Date.now()) {
  if (o.price == null || !o.discountPct) return 0;
  // A discount against the manufacturer's RRP (UVP) is usually inflated.
  let s = o.oldPriceIsUVP ? o.discountPct * 0.6 : o.discountPct;
  const conds = (o.conditions ?? []).join(' ').toLowerCase();
  if (/nur online/.test(conds)) s *= 0.4; // not in the shop down the road
  if (/lidl plus|coupon|app|payback|karte/.test(conds)) s *= 0.85; // needs an app or card
  if (o.validFrom && o.validFrom > now) s *= 0.9; // can't buy it yet
  return Math.round(s);
}

/**
 * Best offers first, with at most `perStore` per store so one store's
 * leaflet doesn't take over. `boost` is a Set of offer ids (e.g. watchlist
 * matches) that get pushed up.
 */
export function bestDeals(offers, { limit = 12, perStore = 4, minScore = 20, boost = new Set(), now = Date.now() } = {}) {
  const seen = new Set();
  const scored = [];
  for (const o of offers) {
    if (seen.has(o.id) || (o.validUntil && o.validUntil < now)) continue;
    seen.add(o.id);
    const score = dealScore(o, now) + (boost.has(o.id) ? 25 : 0);
    if (score >= minScore) scored.push({ offer: o, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.offer.price ?? 0) - (b.offer.price ?? 0));
  const perStoreCount = new Map();
  const out = [];
  // The same product often sits in two leaflets of one store under slightly
  // different names ("Nutella Plant Based" / "Plant Based"); show it once.
  const sameProduct = (a, b) => a.retailer === b.retailer && a.price === b.price && a.oldPrice === b.oldPrice
    && (fold(a.title).includes(fold(b.title)) || fold(b.title).includes(fold(a.title)));
  for (const s of scored) {
    if (out.some((x) => sameProduct(x, s.offer))) continue;
    const key = s.offer.retailer ?? s.offer.retailerName;
    const n = perStoreCount.get(key) ?? 0;
    if (n >= perStore) continue;
    perStoreCount.set(key, n + 1);
    out.push({ ...s.offer, score: s.score });
    if (out.length >= limit) break;
  }
  return out;
}

const fold = (s) => String(s ?? '').toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .replace(/[^a-z0-9]/g, '');

/** Does this offer match a watchlist keyword? Umlauts and case don't matter. */
export function matchesKeyword(o, keyword) {
  const needle = fold(keyword);
  return needle.length >= 2 && fold(`${o.title} ${o.brand ?? ''} ${o.description ?? ''}`).includes(needle);
}

export { fold };

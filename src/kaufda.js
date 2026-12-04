// Turns kaufDA's public city pages into a small, clean format.
//
// kaufDA renders its pages with Next.js, so every page carries its data as
// JSON in <script id="__NEXT_DATA__">. We read that instead of scraping HTML.
import { RETAILER_BY_PUBLISHER } from './retailers.js';

export const KAUFDA_BASE = 'https://www.kaufda.de';

const NEXT_DATA_RE = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/;

export function extractNextData(html) {
  const m = NEXT_DATA_RE.exec(html);
  if (!m) throw new Error('kaufda: __NEXT_DATA__ not found');
  return JSON.parse(m[1]);
}

function pageInfo(next) {
  const info = next?.props?.pageProps?.pageInformation;
  if (!info) throw new Error('kaufda: pageInformation missing');
  return info;
}

/** "2026-12-05T22:00:00.000+0000" → epoch ms (the "+0000" form isn't ISO 8601). */
export function parseDate(s) {
  if (!s) return null;
  const t = Date.parse(String(s).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isFinite(t) ? t : null;
}

const TRANSLIT = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };

/** "hähnchen brust" → "Haehnchen-Brust", the way kaufDA spells its URL segments. */
export function toSlug(input) {
  return String(input ?? '')
    .trim()
    .replace(/[äöüÄÖÜß]/g, (c) => TRANSLIT[c])
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join('-');
}

export function publisherPageUrl(city, retailer) {
  return `${KAUFDA_BASE}/${toSlug(city)}/${retailer.kaufda}`;
}

export function searchPageUrl(city, keyword) {
  return `${KAUFDA_BASE}/${toSlug(city)}/Angebote/${toSlug(keyword)}`;
}

export function brochureUrl(brochureId, page) {
  const u = new URL('/webapp/', KAUFDA_BASE);
  u.searchParams.set('brochureId', String(brochureId));
  if (page) u.searchParams.set('page', String(page));
  return u.toString();
}

const round2 = (n) => Math.round(n * 100) / 100;

function cleanBasePrice(s) {
  // kaufDA mixes "(1 kg = 2.78)", "kg-Preis 4.60" and "EUR 0,66 / 1,0 St".
  const t = String(s ?? '').trim().replace(/^\((.*)\)$/, '$1');
  return t || null;
}

function conditionsOf(prices, title) {
  const out = [];
  for (const c of prices?.conditions ?? []) {
    for (const v of Object.values(c ?? {})) {
      const s = String(v ?? '').trim();
      // "je" ("each") carries no information on its own.
      if (s && !/^je$/i.test(s)) out.push(s);
    }
  }
  const d = String(prices?.description ?? '').trim();
  if (d) out.push(d);
  // REWE repeats the product name here; that's not a condition.
  const t = String(title ?? '').toLowerCase();
  return [...new Set(out)].filter((c) => !t || (!t.includes(c.toLowerCase()) && !c.toLowerCase().includes(t)));
}

export function normalizeOffer(item, fallbackRetailer = null) {
  const p = item.prices ?? {};
  const price = typeof p.mainPrice === 'number' && p.mainPrice > 0 ? round2(p.mainPrice) : null;
  const ref = typeof p.secondaryPrice === 'number' && p.secondaryPrice > 0 ? round2(p.secondaryPrice) : null;
  const oldPrice = price != null && ref != null && ref > price ? ref : null;
  const retailer = RETAILER_BY_PUBLISHER.get(item.publisherId) ?? fallbackRetailer;
  const parent = item.parentContent ?? {};
  const brochureId = parent.legacyId ?? null;
  const page = parent.page?.number ?? null;
  const desc = String(item.description ?? '').trim();
  // dm sends pack sizes like "1.0 ct" as the description; they say nothing.
  const usefulDesc = desc && desc !== item.title && !/^\d+([.,]\d+)?\s*(ct|st|stk)\.?$/i.test(desc);
  return {
    id: String(item.id),
    retailer: retailer?.id ?? null,
    retailerName: retailer?.name ?? item.publisherName ?? null,
    title: String(item.title ?? '').trim(),
    brand: item.brand ? String(item.brand).trim() : null,
    description: usefulDesc ? desc : null,
    price,
    priceFrom: Boolean(p.priceRange),
    oldPrice,
    oldPriceIsUVP: oldPrice != null && Boolean(p.secondaryPriceIsUVP),
    discountPct: oldPrice != null ? Math.round((1 - price / oldPrice) * 100) : null,
    basePrice: cleanBasePrice(p.priceByBaseUnit),
    conditions: conditionsOf(p, item.title),
    category: categoryOf(item),
    image: item.offerImages?.url?.normal ?? item.offerImages?.url?.large ?? null,
    imageLarge: item.offerImages?.url?.large ?? null,
    validFrom: parseDate(item.validFrom),
    validUntil: parseDate(item.validUntil),
    brochureId: brochureId ? String(brochureId) : null,
    page,
    url: brochureId ? brochureUrl(brochureId, page) : null,
  };
}

// categoryPaths are breadcrumbs like Lebensmittel › Produkte › Lebensmittel ›
// Milchprodukte › Milch. Prefer the "Produkte" tree over the "Marken" (brands)
// tree and pick the level right under its top-level group.
function categoryOf(item) {
  const paths = item.categoryPaths ?? [];
  const product = paths.find((path) => path.some((n) => n?.name === 'Produkte')) ?? paths[0];
  if (!product?.length) return null;
  const names = product.map((n) => String(n?.name ?? '').trim()).filter(Boolean);
  const i = names.indexOf('Produkte');
  const pick = i >= 0 ? (names[i + 2] ?? names[i + 1]) : (names[1] ?? names[0]);
  return pick && !GENERIC_CATEGORIES.has(pick) ? pick : null;
}

const GENERIC_CATEGORIES = new Set(['Marken', 'Produkte', 'Marken Lebensmittel']);

export function normalizeBrochure(b) {
  const cover = b.pages?.[0]?.url ?? {};
  return {
    id: String(b.id),
    kind: b.type === 'DYNAMIC' ? 'collection' : 'leaflet',
    title: String(b.title ?? '').trim(),
    pageCount: b.pageCount ?? null,
    validFrom: parseDate(b.validFrom),
    validUntil: parseDate(b.validUntil),
    cover: cover.normal ?? cover.large ?? null,
    coverLarge: cover.large ?? null,
    url: brochureUrl(b.id),
  };
}

function dedupeBy(list, key) {
  const seen = new Set();
  return list.filter((x) => (seen.has(x[key]) ? false : seen.add(x[key])));
}

/** Store page: https://www.kaufda.de/Karlsruhe/Lidl/p-r74 */
export function parsePublisherPage(next, retailer, now = Date.now()) {
  const info = pageInfo(next);
  const raw = [...(info.brochures?.viewer ?? []), ...(info.brochures?.publisher ?? [])]
    // BROCHURE = a classic leaflet, DYNAMIC = an online offer collection (dm uses these).
    .filter((b) => ['BROCHURE', 'DYNAMIC'].includes(b.type ?? 'BROCHURE'))
    // The viewer slot can hold another store's brochure; keep only this store's.
    .filter((b) => !b.publisher?.id || !RETAILER_BY_PUBLISHER.has(b.publisher.id) || b.publisher.id === retailer.publisherId);
  const brochures = dedupeBy(raw.map(normalizeBrochure), 'id')
    .filter((b) => b.validUntil == null || b.validUntil > now)
    .sort((a, b) => (a.validFrom ?? 0) - (b.validFrom ?? 0) || (a.validUntil ?? 0) - (b.validUntil ?? 0));
  const main = info.offers?.main ?? {};
  const offers = dedupeBy((main.items ?? []).filter((i) => i.type === 'OFFER' || !i.type).map((i) => normalizeOffer(i, retailer)), 'id')
    .filter((o) => o.validUntil == null || o.validUntil > now);
  return {
    retailer: retailer.id,
    city: info.location?.cityDisplayName ?? null,
    brochures,
    offers,
    totalOffers: typeof main.totalItems === 'number' ? main.totalItems : offers.length,
  };
}

/** Keyword page: https://www.kaufda.de/Karlsruhe/Angebote/Nutella */
export function parseSearchPage(next, now = Date.now()) {
  const info = pageInfo(next);
  const groups = [info.offers?.main?.items, info.offers?.otherPublishers?.items, info.offers?.topRanked?.items];
  const offers = dedupeBy(groups.flat().filter(Boolean).filter((i) => i.type === 'OFFER' || !i.type).map((i) => normalizeOffer(i)), 'id')
    .filter((o) => o.validUntil == null || o.validUntil > now);
  const kw = info.keyword;
  return {
    keyword: (kw && typeof kw === 'object' ? kw.name : kw) ?? null,
    city: info.location?.cityDisplayName ?? null,
    offers,
  };
}

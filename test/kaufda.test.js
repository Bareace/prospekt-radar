import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractNextData, parseDate, parsePublisherPage, parseSearchPage, toSlug, searchPageUrl, publisherPageUrl } from '../src/kaufda.js';
import { RETAILER_BY_ID } from '../src/retailers.js';
import { storeNext, searchNext, toHtml, NOW } from './fixtures.js';

const lidl = RETAILER_BY_ID.get('lidl');

test('extractNextData reads the embedded JSON and fails loudly without it', () => {
  assert.deepEqual(extractNextData(toHtml({ a: 1 })), { a: 1 });
  assert.throws(() => extractNextData('<html></html>'), /__NEXT_DATA__/);
});

test('parseDate understands the +0000 offset form', () => {
  assert.equal(parseDate('2026-12-05T22:00:00.000+0000'), Date.UTC(2026, 11, 5, 22));
  assert.equal(parseDate(null), null);
  assert.equal(parseDate('nonsense'), null);
});

test('toSlug matches kaufDA URL spelling', () => {
  assert.equal(toSlug('hähnchen'), 'Haehnchen');
  assert.equal(toSlug('  München '), 'Muenchen');
  assert.equal(toSlug('coca cola'), 'Coca-Cola');
  assert.equal(toSlug('Weißwein!'), 'Weisswein');
  assert.equal(searchPageUrl('karlsruhe', 'nutella'), 'https://www.kaufda.de/Karlsruhe/Angebote/Nutella');
  assert.equal(publisherPageUrl('Karlsruhe', lidl), 'https://www.kaufda.de/Karlsruhe/Lidl/p-r74');
});

test('store page: brochures are de-duplicated, expired ones dropped, sorted by start', () => {
  const r = parsePublisherPage(storeNext(), lidl, NOW);
  assert.equal(r.city, 'Karlsruhe');
  assert.deepEqual(r.brochures.map((b) => b.id), ['2501000009', '2501000001', '2501000002']);
  const next = r.brochures[2];
  assert.equal(next.pageCount, 78);
  assert.equal(next.kind, 'leaflet');
  assert.equal(next.url, 'https://www.kaufda.de/webapp/?brochureId=2501000002');
  assert.equal(next.cover, 'https://cover/1?n');
});

test('store page: offers are normalised', () => {
  const r = parsePublisherPage(storeNext(), lidl, NOW);
  assert.equal(r.totalOffers, 1000);
  assert.deepEqual(r.offers.map((o) => o.id), ['offer-1', 'offer-2']);
  const [milk, fryer] = r.offers;
  assert.equal(milk.retailer, 'lidl');
  assert.equal(milk.price, 0.99);
  assert.equal(milk.oldPrice, 1.19);
  assert.equal(milk.discountPct, 17);
  assert.equal(milk.basePrice, '1 l = 0.99');
  assert.deepEqual(milk.conditions, ['Mit Lidl Plus']); // "je" dropped
  assert.equal(milk.category, 'Milchprodukte'); // product tree, not the brand tree
  assert.equal(milk.page, 14);
  assert.equal(milk.url, 'https://www.kaufda.de/webapp/?brochureId=2501000001&page=14');
  assert.equal(fryer.oldPriceIsUVP, true);
  assert.equal(fryer.discountPct, 46);
  assert.deepEqual(fryer.conditions, ['Nur online']);
  assert.equal(fryer.category, null);
});

test('search page: maps publishers to known stores and keeps unknown ones', () => {
  const r = parseSearchPage(searchNext(), NOW);
  assert.equal(r.keyword, 'Nutella');
  const [rewe, edeka] = r.offers;
  assert.equal(rewe.retailer, 'rewe');
  assert.deepEqual(rewe.conditions, []); // description repeating the title isn't a condition
  assert.equal(edeka.retailer, null);
  assert.equal(edeka.retailerName, 'EDEKA');
  assert.equal(edeka.oldPrice, null);
  assert.equal(edeka.discountPct, null);
});

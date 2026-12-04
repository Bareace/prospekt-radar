// Trimmed, made-up pages in the shape kaufDA serves (only the fields we read).

const offer = (over = {}) => ({
  type: 'OFFER',
  id: 'offer-1',
  publisherId: 'DE-1013',
  publisherName: 'Lidl',
  parentContent: { id: 'c-1', legacyId: '2501000001', type: 'static_brochure', page: { number: 14 } },
  offerImages: { url: { thumbnail: 'https://img/1?t', normal: 'https://img/1?n', large: 'https://img/1' } },
  title: 'H-Milch 1,5 % Fett',
  description: 'versch. Sorten',
  brand: 'Milbona',
  categoryPaths: [
    [{ id: 'a', name: 'Lebensmittel und Getränke' }, { id: 'b', name: 'Marken' }, { id: 'c', name: 'Milbona' }],
    [{ id: 'a', name: 'Lebensmittel und Getränke' }, { id: 'd', name: 'Produkte' }, { id: 'e', name: 'Lebensmittel' }, { id: 'f', name: 'Milchprodukte' }, { id: 'g', name: 'Milch' }],
  ],
  validFrom: '2026-11-29T23:00:00.000+0000',
  validUntil: '2026-12-05T22:00:00.000+0000',
  prices: {
    mainPrice: 0.99, secondaryPrice: 1.19, secondaryPriceIsUVP: false, mainPriceFrequency: 'ONCE',
    priceByBaseUnit: '(1 l = 0.99)', conditions: [{ other: 'je' }, { other: 'Mit Lidl Plus' }], priceRange: false, description: '',
  },
  ...over,
});

const brochure = (over = {}) => ({
  title: 'LIDL LOHNT SICH',
  type: 'BROCHURE',
  id: 2501000001,
  validFrom: '2026-11-29T23:00:00.000+0000',
  validUntil: '2026-12-05T22:00:00.000+0000',
  pages: [{ page: 1, url: { normal: 'https://cover/1?n', large: 'https://cover/1' } }],
  publisher: { id: 'DE-1013', name: 'Lidl' },
  pageCount: 79,
  ...over,
});

export function storeNext() {
  return {
    props: {
      pageProps: {
        pageInformation: {
          type: 'LOCAL_PUBLISHER_PAGE',
          location: { cityDisplayName: 'Karlsruhe', zip: '76133' },
          brochures: {
            viewer: [brochure({ id: 2501000009, title: 'Weihnachten', validFrom: '2026-10-18T22:00:00.000+0000', validUntil: '2026-12-24T22:00:00.000+0000', pageCount: 47 })],
            publisher: [
              brochure(),
              brochure({ id: 2501000002, validFrom: '2026-12-06T23:00:00.000+0000', validUntil: '2026-12-12T22:00:00.000+0000', pageCount: 78 }),
              brochure({ id: 2500000000, validFrom: '2026-11-22T23:00:00.000+0000', validUntil: '2026-11-28T22:00:00.000+0000' }), // expired
              brochure({ id: 2501000009, title: 'Weihnachten' }), // duplicate of viewer
            ],
          },
          offers: {
            main: {
              totalItems: 1000,
              items: [
                offer(),
                offer({ id: 'offer-2', title: 'Heißluftfritteuse', brand: null, description: 'Nur online', categoryPaths: [], prices: { mainPrice: 69.99, secondaryPrice: 129.99, secondaryPriceIsUVP: true, priceByBaseUnit: '', conditions: [{}], priceRange: false, description: 'Nur online' } }),
                offer({ id: 'offer-3', title: 'Old deal', validUntil: '2026-11-28T22:00:00.000+0000' }), // expired
                offer(), // duplicate id
              ],
            },
          },
        },
      },
    },
  };
}

export function searchNext() {
  return {
    props: {
      pageProps: {
        pageInformation: {
          type: 'LOCAL_SEARCH_RESULTS_PAGE',
          keyword: { name: 'Nutella' },
          location: { cityDisplayName: 'Karlsruhe' },
          offers: {
            main: {
              totalItems: 2,
              items: [
                offer({ id: 's-1', publisherId: 'DE-1062', publisherName: 'REWE', title: 'Nutella', prices: { mainPrice: 2.49, secondaryPrice: 3.99, conditions: [], description: 'Nutella', priceByBaseUnit: '(1 kg = 7.11)' } }),
                offer({ id: 's-2', publisherId: 'DE-999', publisherName: 'EDEKA', title: 'Nutella 750 g', prices: { mainPrice: 4.44, secondaryPrice: 0, conditions: [], priceByBaseUnit: '' } }),
              ],
            },
            otherPublishers: { totalItems: 0, items: [] },
          },
        },
      },
    },
  };
}

export const toHtml = (next) => `<!doctype html><html><head></head><body><div id="__next"></div><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next)}</script></body></html>`;

// 2026-12-04 12:00 UTC: after the expired items, before next week's leaflet.
export const NOW = Date.UTC(2026, 11, 4, 12);

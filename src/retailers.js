// Stores the app knows about. `kaufda` is the path segment of the store's
// city page on kaufda.de (https://www.kaufda.de/<City>/<kaufda>), and
// `publisherId` is how kaufDA tags that store's offers in search results.
// `default: true` stores are switched on for new users.
export const RETAILERS = [
  { id: 'lidl', name: 'Lidl', kaufda: 'Lidl/p-r74', publisherId: 'DE-1013', color: '#0050AA', ink: '#FFF000', default: true },
  { id: 'aldi-sued', name: 'ALDI SÜD', kaufda: 'ALDI-SUeD/p-r90', publisherId: 'DE-77', color: '#1C2A5E', ink: '#FFFFFF', default: true },
  { id: 'rewe', name: 'REWE', kaufda: 'REWE/p-r101', publisherId: 'DE-1062', color: '#CC071E', ink: '#FFFFFF', default: true },
  { id: 'dm', name: 'dm', kaufda: 'dm-drogerie-markt/p-r104', publisherId: 'DE-909', color: '#2C3E8F', ink: '#FFD200', default: true },
  { id: 'rossmann', name: 'Rossmann', kaufda: 'Rossmann/p-r98', publisherId: 'DE-1064', color: '#C3002D', ink: '#FFFFFF', default: true },
  { id: 'edeka', name: 'EDEKA', kaufda: 'EDEKA/p-r107', publisherId: 'DE-220164', color: '#1C4E9C', ink: '#FFE500', default: true },
  { id: 'e-center', name: 'E center', kaufda: 'E-center/p-r110', publisherId: 'DE-3443181', color: '#0B2D6B', ink: '#FFE500', default: false },
  { id: 'kaufland', name: 'Kaufland', kaufda: 'Kaufland/p-r2801', publisherId: 'DE-424316869', color: '#E10915', ink: '#FFFFFF', default: false },
  { id: 'penny', name: 'Penny', kaufda: 'Penny-Markt/p-r75', publisherId: 'DE-1050', color: '#CD1414', ink: '#FFE600', default: false },
  { id: 'netto', name: 'Netto', kaufda: 'Netto-Marken-Discount/p-r9', publisherId: 'DE-1034', color: '#FFE500', ink: '#D2001C', default: false },
];

export const RETAILER_BY_ID = new Map(RETAILERS.map((r) => [r.id, r]));
export const RETAILER_BY_PUBLISHER = new Map(RETAILERS.map((r) => [r.publisherId, r]));

export function publicRetailer(r) {
  const { kaufda, publisherId, ...rest } = r;
  return rest;
}

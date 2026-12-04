# Prospekt Radar

This week's leaflets and offers from Lidl, ALDI SÜD, REWE, dm and Rossmann in your city, all in one place. Add the things you buy often to a watchlist and see every week which store has them on offer, then put deals on a shopping list grouped by store.

<p align="center"><img src="docs/screenshot.jpg" alt="Watchlist with Nutella offers, Lidl store page with leaflets, and an offer detail sheet with a yellow price sticker" width="720"></p>

## Features

- **Leaflets (Prospekte)** for every store in your city: the current ones and next week's as soon as they're published, opening in kaufDA's leaflet viewer
- **Selected offers per store** with price, old price or RRP, discount, price per kg/l, conditions such as *Mit Lidl Plus* or *Nur online*, and validity
- **Watchlist**: save keywords like *Nutella*, *Kaffee* or *Hähnchen* and see this week's matches across your stores on the home screen
- **Search** across all stores in the city, with an option to include stores you've hidden
- **Shopping list** grouped by store with totals, tick-off and expired markers (stored on your phone)
- Category filter and sorting by price or discount on store pages
- Choose your city and stores (Kaufland, Penny and Netto are available too)
- Turkish, German and English UI; light and dark mode; installable as a PWA on your phone
- **Zero runtime dependencies**: Node.js standard library only

## How it works

```
Browser (vanilla JS PWA)  ──►  Node server (/api/*)  ──►  kaufDA city pages
  • watchlist, list,           • reads the JSON Next.js      kaufda.de/Karlsruhe/Lidl/p-r74
    settings in localStorage     embeds in each page          kaufda.de/Karlsruhe/Angebote/Nutella
  • 30 min offline cache       • 30 min cache, request
                                 de-duplication
                               • serves the static app
```

kaufDA renders its public pages with Next.js, so each page carries its data as JSON in `<script id="__NEXT_DATA__">`. The server fetches the city page of each store and the keyword page for searches, reads that JSON and turns it into a clean format:

```json
{
  "retailer": "lidl", "title": "H-Milch 1,5 % Fett", "brand": "Milbona",
  "price": 0.99, "oldPrice": 1.19, "discountPct": 17, "basePrice": "1 l = 0.99",
  "conditions": ["Mit Lidl Plus"], "category": "Milchprodukte",
  "validFrom": 1796079600000, "validUntil": 1796508000000,
  "page": 14, "url": "https://www.kaufda.de/webapp/?brochureId=…&page=14"
}
```

### Limits

- A store's city page includes **16 selected offers** out of the few hundred in its leaflets. The full set is in the leaflet itself, which the app links to.
- Search only works for words kaufDA has a page for (brands and common German product words work well: *Milch*, *Kaffee*, *Nivea*). For other words, the app still matches them against the offers it has already loaded.
- The data is what kaufDA publishes; prices can differ between branches.
- This depends on kaufDA's page structure. If they change it, `src/kaufda.js` is the only file to update.

This is a personal, non-commercial project. Requests are cached for 30 minutes and sent with an identifying User-Agent, so normal use means a handful of page loads per hour.

### API

| Endpoint | Description |
| --- | --- |
| `GET /api/retailers` | Stores the app knows, with colours and default selection |
| `GET /api/store?id=lidl&city=Karlsruhe` | Leaflets and selected offers for a store in a city |
| `GET /api/search?q=Nutella&city=Karlsruhe` | Offers matching a keyword in a city (`found: false` if kaufDA doesn't know the word) |
| `GET /healthz` | Health check |

`city` defaults to `Karlsruhe` (or `DEFAULT_CITY`). Store ids: `lidl`, `aldi-sued`, `rewe`, `dm`, `rossmann`, `kaufland`, `penny`, `netto`.

## Run locally

Requires Node.js 20+.

```bash
git clone https://github.com/Bareace/prospekt-radar.git
cd prospekt-radar
npm start          # http://localhost:3000
npm test           # unit + integration tests (no network needed)
```

`npm run dev` restarts on file changes. Set `PORT` to change the port and `DEFAULT_CITY` to change the default city.

## Deploy

Any Node host works; there is nothing to build.

- **Render**: `render.yaml` is included. Create a new Blueprint from the repo.
- **Docker**: `docker build -t prospekt-radar . && docker run -p 3000:3000 prospekt-radar`

Open the deployed URL on your phone and choose *Add to Home Screen* to install it.

## Adding a store

Add a line to `src/retailers.js`. `kaufda` is the path after the city on the store's kaufDA page (e.g. `https://www.kaufda.de/Karlsruhe/Lidl/p-r74` → `Lidl/p-r74`), and `publisherId` is the `publisherId` its offers carry in the page JSON.

## License

MIT. Offer data, images and leaflets belong to kaufDA and the respective retailers.

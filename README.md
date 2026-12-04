# Prospekt Radar

This week's leaflets and offers from Lidl, ALDI SÜD, REWE, EDEKA, dm and Rossmann in your city, all in one place. The best deals come first, the things you buy often are on a watchlist, and every morning a push notification tells you what's worth a look.

<p align="center"><img src="docs/screenshot.jpg" alt="Watchlist with Nutella offers, Lidl store page with leaflets, and an offer detail sheet with a yellow price sticker" width="720"></p>

## Features

- **Top deals** first: offers ranked by real saving (discounts against an RRP, online-only or app-only offers count for less), boosted when they match your watchlist
- **Push notifications** every morning when something on your watchlist is on offer, a very good deal shows up, or a new leaflet is out
- **Leaflets (Prospekte)** for every store in your city: the current ones and next week's as soon as they're published, opening in kaufDA's leaflet viewer
- **Selected offers per store** with price, old price or RRP, discount, price per kg/l, conditions such as *Mit Lidl Plus* or *Nur online*, and validity
- **Watchlist**: save keywords like *Nutella*, *Kaffee* or *Hähnchen* and see this week's matches across your stores on the home screen
- **Search** across all stores in the city, with an option to include stores you've hidden
- **Shopping list** grouped by store with totals, tick-off and expired markers (stored on your phone)
- Category filter and sorting by price or discount on store pages
- Choose your city and stores (E center, Kaufland, Penny and Netto are available too)
- Turkish, German and English UI, with **product names translated** by DeepL (the German original stays visible where you need it in the shop), and searches like *süt* turned into *Milch* for kaufDA
- Light and dark mode; installable as a PWA on your phone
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

### Translation

Leaflets are German. With `DEEPL_API_KEY` set, the app translates product names, conditions, categories and leaflet titles to Turkish or English, and translates Turkish or English search and watchlist words to German before asking kaufDA. Descriptions are only translated when you open an offer.

DeepL's free plan has a limited character allowance, so every text is translated once and then kept: on the server in memory, and on each phone in localStorage. Each visitor can spend at most 20,000 new characters a day. If the allowance runs out or no key is set, the app quietly shows the German names. *Settings › Translate product names* turns it off per device.

Get a key at [deepl.com/pro-api](https://www.deepl.com/pro-api) (free plan), then set `DEEPL_API_KEY` on Render. Add the same key as a GitHub Actions secret to get translated product names in notifications too.

### Notifications

```
Phone (Settings › Notifications)                    GitHub Actions, every morning
  subscribes to Web Push ─► POST /api/push/config      .github/workflows/notify.yml
                             └► saves devices +          reads PUSH_CONFIG, fetches kaufDA,
                                watchlist to the  ─────► decides what's new (src/notify.js),
                                PUSH_CONFIG repo         sends Web Push (src/webpush.js)
                                variable
```

The free web server sleeps and loses its disk, so the daily check runs on GitHub Actions instead, and settings are kept in a repository variable. Every device has its own city, stores, watchlist and notification types, so friends can use the same server (up to 20 devices); each kaufDA page is still fetched only once per run. Web Push encryption (RFC 8291) and VAPID signing (RFC 8292) are implemented with `node:crypto`, still with no dependencies. What was already sent is remembered between runs in the Actions cache, so you hear about each offer and leaflet once.

**Setup (once):**

1. Run `npm run vapid` to get a key pair.
2. Create a [fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new) for this repository only, with the repository permission **Variables: Read and write**.
3. On Render (Environment), set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (e.g. `mailto:you@example.com`), `NOTIFY_TOKEN` (any long random string; you type it once in the app), `GITHUB_TOKEN` (the token from step 2) and `GITHUB_REPO` (e.g. `Bareace/prospekt-radar`).
4. In the GitHub repository (Settings › Secrets and variables › Actions), add the secrets `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` with the same values.
5. In the app: Settings › Notifications, enter the `NOTIFY_TOKEN`, choose what you want to hear about and tap *Turn on for this device*. *Send a test* checks the whole path.

**Friends:** send them the app's address and the `NOTIFY_TOKEN`. They set up their own watchlist and stores, then turn notifications on in Settings; nobody's settings affect anyone else's. Anyone with the token can sign devices up, so only share it with people you trust, and change it on Render if you need to lock everyone else out (devices that are already signed up keep working).

On iPhone and iPad (iOS 16.4+), Web Push only works in the installed app: add it to the Home Screen first and open it from there. To run the check right away, start the *Notify* workflow by hand in the Actions tab; tick *force* to resend everything. Locally, `DRY_RUN=true PUSH_CONFIG='…' npm run notify` prints what each device would get without sending anything.

### API

| Endpoint | Description |
| --- | --- |
| `GET /api/retailers` | Stores the app knows, with colours and default selection |
| `GET /api/store?id=lidl&city=Karlsruhe` | Leaflets and selected offers for a store in a city |
| `GET /api/search?q=Nutella&city=Karlsruhe&lang=tr` | Offers matching a keyword in a city (`found: false` if kaufDA doesn't know the word). With `lang=tr` or `en`, the word is translated to German first (`searchedAs`) |
| `POST /api/translate` | Translate German product texts: `{ "texts": [...], "to": "tr" }` (needs `DEEPL_API_KEY` on the server) |
| `GET /api/push/key` | Whether notifications are set up, and the VAPID public key |
| `POST /api/push/config` | Save this device's push subscription and its settings, or remove it with `unsubscribe: true` (needs `NOTIFY_TOKEN`) |
| `POST /api/push/test` | Send a test notification to a subscription (needs `NOTIFY_TOKEN`) |
| `GET /healthz` | Health check |

`city` defaults to `Karlsruhe` (or `DEFAULT_CITY`). Store ids: `lidl`, `aldi-sued`, `rewe`, `edeka`, `dm`, `rossmann`, `e-center`, `kaufland`, `penny`, `netto`.

## Run locally

Requires Node.js 20+.

```bash
git clone https://github.com/Bareace/prospekt-radar.git
cd prospekt-radar
npm start          # http://localhost:3000
npm test           # unit + integration tests (no network needed)
```

`npm run dev` restarts on file changes. `npm run vapid` prints a new VAPID key pair for notifications. Set `PORT` to change the port and `DEFAULT_CITY` to change the default city.

## Deploy

Any Node host works; there is nothing to build.

- **Render**: `render.yaml` is included. Create a new Blueprint from the repo.
- **Docker**: `docker build -t prospekt-radar . && docker run -p 3000:3000 prospekt-radar`

Open the deployed URL on your phone and choose *Add to Home Screen* to install it.

## Adding a store

Add a line to `src/retailers.js`. `kaufda` is the path after the city on the store's kaufDA page (e.g. `https://www.kaufda.de/Karlsruhe/Lidl/p-r74` → `Lidl/p-r74`), and `publisherId` is the `publisherId` its offers carry in the page JSON.

## License

MIT. Offer data, images and leaflets belong to kaufDA and the respective retailers.

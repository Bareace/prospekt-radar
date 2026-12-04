// Daily notification job, run by .github/workflows/notify.yml.
//
// Reads your settings from PUSH_CONFIG, fetches this week's offers straight
// from kaufDA, works out what's new (src/notify.js) and sends Web Push
// messages to your devices. What was already sent is kept in STATE_FILE,
// which the workflow carries from one run to the next.
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULTS } from '../src/app.js';
import { extractNextData, parsePublisherPage, parseSearchPage, publisherPageUrl, searchPageUrl } from '../src/kaufda.js';
import { planNotifications, selectedStores } from '../src/notify.js';
import { RETAILER_BY_ID } from '../src/retailers.js';
import { sendPush, vapidFromEnv } from '../src/webpush.js';

const env = process.env;
const STATE_FILE = env.STATE_FILE || '.notify-state/state.json';
const force = env.FORCE === 'true';
const log = (...a) => console.log(...a);

async function summary(text) {
  log(text);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

async function page(url) {
  const r = await fetch(url, {
    headers: { Accept: 'text/html', 'Accept-Language': 'de-DE,de;q=0.9', 'User-Agent': DEFAULTS.userAgent },
    signal: AbortSignal.timeout(20_000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return extractNextData(await r.text());
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let config;
  try { config = JSON.parse(env.PUSH_CONFIG || 'null'); } catch { config = null; }
  if (!config?.devices?.length) return summary('No devices registered yet. Turn on notifications in the app\'s settings first.');
  const vapid = vapidFromEnv(env);
  if (!vapid) throw new Error('VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY secrets are missing');

  const data = { stores: {}, searches: {} };
  let failures = 0;
  for (const id of selectedStores(config)) {
    try {
      const next = await page(publisherPageUrl(config.city, RETAILER_BY_ID.get(id)));
      if (next) data.stores[id] = parsePublisherPage(next, RETAILER_BY_ID.get(id));
    } catch (err) { failures++; log(`store ${id}: ${err.message}`); }
    await pause(500);
  }
  if (config.rules?.watch !== false) {
    for (const kw of config.watch ?? []) {
      try {
        const next = await page(searchPageUrl(config.city, kw));
        data.searches[kw] = next ? parseSearchPage(next).offers : [];
      } catch (err) { failures++; log(`search ${kw}: ${err.message}`); }
      await pause(500);
    }
  }
  if (failures && !Object.keys(data.stores).length) throw new Error('kaufDA unreachable, nothing sent');

  let state = null;
  try { state = JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch { /* first run */ }

  const plan = planNotifications(data, config, state, { force });
  await summary(`${config.city}: ${Object.keys(data.stores).length} stores, ${config.watch?.length ?? 0} watch keywords, ${plan.messages.length} notification(s)${state ? '' : ' (first run: current leaflets remembered, not announced)'}`);

  const gone = [];
  for (const message of plan.messages) {
    await summary(`- **${message.title}**\n  ${message.body.replace(/\n/g, '\n  ')}`);
    for (const device of config.devices) {
      try {
        const r = await sendPush(device, message, vapid);
        if (r.gone) gone.push(device.label || new URL(device.endpoint).hostname);
        else if (!r.ok) log(`push to ${new URL(device.endpoint).hostname} failed: ${r.status}`);
      } catch (err) { log(`push failed: ${err.message}`); }
    }
  }
  if (gone.length) await summary(`Some devices are no longer subscribed (${[...new Set(gone)].join(', ')}). Turn notifications off and on again in the app on that device.`);

  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify(plan.state));
}

main().catch((err) => { console.error(err); process.exit(1); });

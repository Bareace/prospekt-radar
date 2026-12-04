// Daily notification job, run by .github/workflows/notify.yml.
//
// Reads every device's settings from PUSH_CONFIG, fetches this week's offers
// straight from kaufDA (each page once, however many devices need it), works
// out what's new for each device (src/notify.js) and sends Web Push messages.
// What was already sent is kept per device in STATE_FILE, which the workflow
// carries from one run to the next.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULTS } from '../src/app.js';
import { extractNextData, parsePublisherPage, parseSearchPage, publisherPageUrl, searchPageUrl, toSlug } from '../src/kaufda.js';
import { planNotifications, selectedStores } from '../src/notify.js';
import { normalizeConfig } from '../src/pushconfig.js';
import { RETAILER_BY_ID } from '../src/retailers.js';
import { sendPush, vapidFromEnv } from '../src/webpush.js';
import { translatorFromEnv } from '../src/translate.js';

const env = process.env;
const STATE_FILE = env.STATE_FILE || '.notify-state/state.json';
const force = env.FORCE === 'true';
const dryRun = env.DRY_RUN === 'true'; // plan and print, send nothing
const log = (...a) => console.log(...a);

async function summary(text) {
  log(text);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fetches each kaufDA page at most once per run. */
function pageCache() {
  const pages = new Map();
  return async (url) => {
    if (pages.has(url)) return pages.get(url);
    const p = (async () => {
      await pause(400); // be gentle
      const r = await fetch(url, {
        headers: { Accept: 'text/html', 'Accept-Language': 'de-DE,de;q=0.9', 'User-Agent': DEFAULTS.userAgent },
        signal: AbortSignal.timeout(20_000),
      });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return extractNextData(await r.text());
    })();
    pages.set(url, p);
    return p;
  };
}

export const deviceKey = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('base64url').slice(0, 16);

async function dataFor(device, page) {
  const data = { stores: {}, searches: {} };
  let ok = 0;
  for (const id of selectedStores(device)) {
    const r = RETAILER_BY_ID.get(id);
    try {
      const next = await page(publisherPageUrl(device.city, r));
      if (next) { data.stores[id] = parsePublisherPage(next, r); ok++; }
    } catch (err) { log(`${device.city}/${id}: ${err.message}`); }
  }
  if (device.rules?.watch !== false) {
    for (const kw of device.watch ?? []) {
      try {
        const next = await page(searchPageUrl(device.city, kw));
        data.searches[kw] = next ? parseSearchPage(next).offers : [];
      } catch (err) { log(`${device.city}/${kw}: ${err.message}`); }
    }
  }
  return ok ? data : null;
}

async function main() {
  let raw;
  try { raw = JSON.parse(env.PUSH_CONFIG || 'null'); } catch { raw = null; }
  const { devices } = normalizeConfig(raw);
  if (!devices.length) return summary('No devices registered yet. Turn on notifications in the app\'s settings first.');
  const vapid = vapidFromEnv(env);
  if (!vapid) throw new Error('VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY secrets are missing');

  let saved = null;
  try { saved = JSON.parse(await readFile(STATE_FILE, 'utf8')); } catch { /* first run */ }
  // Older state files had one `sent` list for everyone.
  const states = saved?.devices ?? {};
  const legacy = saved && !saved.devices ? { sent: saved.sent ?? {} } : null;

  const page = pageCache();
  const translator = translatorFromEnv(env); // optional: DEEPL_API_KEY secret
  const nextStates = {};
  let sentCount = 0;
  let failed = 0;

  for (const device of devices) {
    const key = deviceKey(device.endpoint);
    const name = `${device.label ?? 'device'} ${key.slice(0, 4)} (${toSlug(device.city)})`;
    const data = await dataFor(device, page);
    if (!data) {
      failed++;
      if (states[key]) nextStates[key] = states[key];
      await summary(`- ${name}: kaufDA unreachable, skipped`);
      continue;
    }
    let plan = planNotifications(data, device, states[key] ?? legacy, { force });
    // Product names in Turkish or English: translate only the titles this message uses, then plan again.
    if (translator && ['tr', 'en'].includes(device.lang) && plan.titles.length) {
      try {
        const map = await translator.translate(plan.titles, device.lang);
        plan = planNotifications(data, device, states[key] ?? legacy, { force, titleOf: (s) => map[s] ?? s });
      } catch (err) { log(`translation skipped: ${err.message}`); }
    }
    nextStates[key] = plan.state;
    await summary(`- ${name}: ${plan.messages.length} notification(s)${states[key] || legacy ? '' : ' (first run: current leaflets remembered, not announced)'}`);

    for (const message of plan.messages) {
      await summary(`  - **${message.title}** ${message.body.replace(/\n/g, ' / ')}`);
      if (dryRun) continue;
      try {
        const r = await sendPush(device, message, vapid);
        if (r.gone) { await summary('  - this device is no longer subscribed; it should turn notifications off and on again'); break; }
        if (!r.ok) log(`push failed: ${r.status}`);
        else sentCount++;
      } catch (err) { log(`push failed: ${err.message}`); }
    }
  }

  if (dryRun) return summary('Dry run: nothing sent, state not saved.');
  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify({ v: 2, devices: nextStates }));
  await summary(`${devices.length} device(s), ${sentCount} notification(s) delivered.`);
  if (failed === devices.length) throw new Error('kaufDA unreachable for every device');
}

main().catch((err) => { console.error(err); process.exit(1); });

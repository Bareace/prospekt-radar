// Notification settings live in a GitHub Actions repository variable,
// PUSH_CONFIG. The web server writes it when someone changes settings on
// their phone; the daily notify workflow reads it. That way nothing depends
// on the web server's disk, which free hosts wipe on every restart.
//
// Every device has its own settings (city, stores, watchlist, rules), so
// friends can use the same server without overwriting each other.
import { RETAILER_BY_ID } from './retailers.js';
import { isValidSubscription } from './webpush.js';

export const VARIABLE = 'PUSH_CONFIG';
export const MAX_DEVICES = 20;
const MAX_WATCH = 25;
// GitHub allows 48 KB per variable; stay well below.
const MAX_BYTES = 45_000;

export const DEFAULT_SETTINGS = Object.freeze({ city: 'Karlsruhe', lang: 'de', stores: [], watch: [], rules: { watch: true, deals: true, brochures: true } });

export class ConfigError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/** Upgrades older shapes. v1 had one set of settings shared by all devices. */
export function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return { v: 2, devices: [] };
  if (raw.v === 2) return { v: 2, devices: (raw.devices ?? []).filter((d) => isValidSubscription(d)) };
  const shared = {
    city: raw.city ?? DEFAULT_SETTINGS.city,
    lang: raw.lang ?? DEFAULT_SETTINGS.lang,
    stores: raw.stores ?? [],
    watch: raw.watch ?? [],
    rules: { ...DEFAULT_SETTINGS.rules, ...(raw.rules ?? {}) },
  };
  return { v: 2, devices: (raw.devices ?? []).filter((d) => isValidSubscription(d)).map((d) => ({ ...shared, ...d })) };
}

/** Cleans what a phone sent (never trust it) into a device's settings. */
function cleanSettings(input, previous = DEFAULT_SETTINGS) {
  const out = { ...DEFAULT_SETTINGS, ...previous, rules: { ...DEFAULT_SETTINGS.rules, ...(previous.rules ?? {}) } };
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  if (typeof input.city === 'string' && /^[\p{L} .'-]{2,40}$/u.test(input.city.trim())) out.city = input.city.trim();
  if (['de', 'en', 'tr'].includes(input.lang)) out.lang = input.lang;
  if (Array.isArray(input.stores)) out.stores = [...new Set(input.stores.filter((id) => RETAILER_BY_ID.has(id)))];
  if (Array.isArray(input.watch)) out.watch = [...new Set(input.watch.map((w) => str(w, 40)).filter((w) => w.length >= 2))].slice(0, MAX_WATCH);
  if (input.rules && typeof input.rules === 'object') {
    out.rules = { watch: Boolean(input.rules.watch), deals: Boolean(input.rules.deals), brochures: Boolean(input.rules.brochures) };
  }
  return out;
}

/**
 * Adds, updates or removes the device in `input.subscription`.
 * Throws ConfigError('invalid_subscription' | 'too_many_devices').
 */
export function mergeConfig(current, input, now = Date.now()) {
  const cfg = normalizeConfig(current);
  const sub = input.subscription;
  if (!sub || !isValidSubscription(sub)) throw new ConfigError('invalid_subscription');
  const existing = cfg.devices.find((d) => d.endpoint === sub.endpoint);
  const others = cfg.devices.filter((d) => d.endpoint !== sub.endpoint);
  if (input.unsubscribe) return { v: 2, devices: others };
  if (!existing && others.length >= MAX_DEVICES) throw new ConfigError('too_many_devices');
  const device = {
    endpoint: sub.endpoint,
    keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
    label: String(input.label ?? '').trim().slice(0, 40) || existing?.label || null,
    at: existing?.at ?? now,
    ...cleanSettings(input, existing),
  };
  const next = { v: 2, devices: [...others, device] };
  if (JSON.stringify(next).length > MAX_BYTES) throw new ConfigError('too_many_devices');
  return next;
}

/** Reads and writes the PUSH_CONFIG variable through the GitHub REST API. */
export function githubVariableStore({ token, repo, fetch: fetchImpl = globalThis.fetch }) {
  const base = `https://api.github.com/repos/${repo}/actions/variables`;
  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'prospekt-radar',
  };
  return {
    async read() {
      const r = await fetchImpl(`${base}/${VARIABLE}`, { headers, signal: AbortSignal.timeout(10_000) });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`github ${r.status}`);
      const body = await r.json();
      try { return JSON.parse(body.value); } catch { return null; }
    },
    async write(config) {
      const value = JSON.stringify(config);
      const opts = (method, body) => ({ method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
      let r = await fetchImpl(`${base}/${VARIABLE}`, opts('PATCH', { name: VARIABLE, value }));
      if (r.status === 404) r = await fetchImpl(base, opts('POST', { name: VARIABLE, value }));
      if (!r.ok) throw new Error(`github ${r.status}`);
    },
  };
}

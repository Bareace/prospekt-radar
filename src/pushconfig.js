// Notification settings (devices + what to watch) live in a GitHub Actions
// repository variable, PUSH_CONFIG. The web server writes it when you change
// settings on your phone; the daily notify workflow reads it. That way nothing
// depends on the web server's disk, which free hosts wipe on every restart.
import { RETAILER_BY_ID } from './retailers.js';
import { isValidSubscription } from './webpush.js';

export const VARIABLE = 'PUSH_CONFIG';
const MAX_DEVICES = 5;

export const emptyConfig = () => ({ v: 1, city: 'Karlsruhe', lang: 'de', stores: [], watch: [], rules: { watch: true, deals: true, brochures: true }, devices: [] });

/** Cleans what the phone sent (never trust it), then merges it into `current`. */
export function mergeConfig(current, input, now = Date.now()) {
  const cfg = { ...emptyConfig(), ...(current ?? {}) };
  const str = (v, max) => String(v ?? '').trim().slice(0, max);

  if (typeof input.city === 'string' && /^[\p{L} .'-]{2,40}$/u.test(input.city.trim())) cfg.city = input.city.trim();
  if (['de', 'en', 'tr'].includes(input.lang)) cfg.lang = input.lang;
  if (Array.isArray(input.stores)) cfg.stores = [...new Set(input.stores.filter((id) => RETAILER_BY_ID.has(id)))];
  if (Array.isArray(input.watch)) cfg.watch = [...new Set(input.watch.map((w) => str(w, 60)).filter((w) => w.length >= 2))].slice(0, 30);
  if (input.rules && typeof input.rules === 'object') {
    cfg.rules = { watch: Boolean(input.rules.watch), deals: Boolean(input.rules.deals), brochures: Boolean(input.rules.brochures) };
  }

  let devices = (cfg.devices ?? []).filter((d) => isValidSubscription(d));
  const sub = input.subscription;
  if (sub && isValidSubscription(sub)) {
    devices = devices.filter((d) => d.endpoint !== sub.endpoint);
    if (!input.unsubscribe) {
      devices.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, label: str(input.label, 40) || null, at: now });
    }
  }
  cfg.devices = devices.slice(-MAX_DEVICES);
  return cfg;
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

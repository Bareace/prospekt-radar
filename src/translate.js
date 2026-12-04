// Product names come from German leaflets. This translates them to Turkish
// or English with the DeepL API, and translates search words the other way
// (e.g. "süt" → "Milch") so kaufDA understands them.
//
// DeepL's free plan has a character allowance, so every translation is
// cached, and the app only asks for what it hasn't seen before.

const CONTEXT = 'Product names and short labels from a German supermarket or drugstore leaflet.';
const TARGET = { tr: 'TR', en: 'EN-GB' };
const BATCH = 50;

export class TranslateError extends Error {
  constructor(code) { super(code); this.code = code; }
}

export function createTranslator({ apiKey, fetch: fetchImpl = globalThis.fetch, maxCache = 20_000 }) {
  // Free-plan keys end in ":fx" and use a different host.
  const base = apiKey.endsWith(':fx') ? 'https://api-free.deepl.com' : 'https://api.deepl.com';
  const cache = new Map();
  let charsSent = 0;

  const remember = (key, value) => {
    if (cache.size >= maxCache) cache.delete(cache.keys().next().value);
    cache.set(key, value);
  };

  async function call(texts, targetLang, sourceLang) {
    const body = { text: texts, target_lang: targetLang, context: CONTEXT };
    if (sourceLang) body.source_lang = sourceLang;
    const r = await fetchImpl(`${base}/v2/translate`, {
      method: 'POST',
      headers: { Authorization: `DeepL-Auth-Key ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 456) throw new TranslateError('quota_exceeded');
    if (r.status === 403) throw new TranslateError('bad_key');
    if (!r.ok) throw new TranslateError(`deepl_${r.status}`);
    charsSent += texts.reduce((n, t) => n + t.length, 0);
    return (await r.json()).translations;
  }

  return {
    /** How many characters were sent to DeepL since start (for budgeting). */
    get charsSent() { return charsSent; },

    /** Which of these texts would cost characters (not cached yet)? */
    uncached(texts, lang) {
      return [...new Set(texts)].filter((t) => !cache.has(`${lang}\u0000${t}`));
    },

    /** German → lang. Resolves to { [original]: translation }. */
    async translate(texts, lang) {
      const target = TARGET[lang];
      if (!target) throw new TranslateError('unsupported_language');
      const missing = this.uncached(texts, lang);
      for (let i = 0; i < missing.length; i += BATCH) {
        const chunk = missing.slice(i, i + BATCH);
        const out = await call(chunk, target, 'DE');
        chunk.forEach((t, j) => remember(`${lang}\u0000${t}`, out[j]?.text ?? t));
      }
      return Object.fromEntries([...new Set(texts)].map((t) => [t, cache.get(`${lang}\u0000${t}`) ?? t]));
    },

    /** Any language → German, for search words. Keeps German input as it is. */
    async toGerman(query) {
      const key = `de\u0000${query}`;
      if (cache.has(key)) return cache.get(key);
      const [out] = await call([query], 'DE');
      const result = out?.detected_source_language === 'DE' ? query : (out?.text ?? query).replace(/[.!?]+$/, '');
      remember(key, result);
      return result;
    },
  };
}

export function translatorFromEnv(env = process.env, fetchImpl) {
  return env.DEEPL_API_KEY ? createTranslator({ apiKey: env.DEEPL_API_KEY, ...(fetchImpl && { fetch: fetchImpl }) }) : null;
}

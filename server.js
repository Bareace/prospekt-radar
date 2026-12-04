import { createApp } from './src/app.js';
import { githubVariableStore } from './src/pushconfig.js';
import { vapidFromEnv } from './src/webpush.js';
import { translatorFromEnv } from './src/translate.js';

const port = Number(process.env.PORT) || 3000;
const env = process.env;

const app = createApp({
  ...(env.DEFAULT_CITY && { defaultCity: env.DEFAULT_CITY }),
  // Notifications are optional; they switch on when all of these are set.
  vapid: vapidFromEnv(env),
  notifyToken: env.NOTIFY_TOKEN || null,
  // Product name translation (Turkish/English) switches on with DEEPL_API_KEY.
  translator: translatorFromEnv(env),
  configStore: env.GITHUB_TOKEN && env.GITHUB_REPO ? githubVariableStore({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPO }) : null,
});

app.listen(port, () => {
  console.log(`Prospekt Radar running on http://localhost:${port}`);
});

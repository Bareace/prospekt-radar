import { createApp } from './src/app.js';

const port = Number(process.env.PORT) || 3000;
const app = createApp({
  ...(process.env.DEFAULT_CITY && { defaultCity: process.env.DEFAULT_CITY }),
});

app.listen(port, () => {
  console.log(`Prospekt Radar running on http://localhost:${port}`);
});

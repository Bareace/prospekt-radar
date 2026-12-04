// Caches the app shell so it opens instantly (and offline). Offer data lives
// in localStorage (see app.js), so /api/ is never cached here.
const CACHE = 'prospekt-radar-v2';
const SHELL = ['/', '/index.html', '/style.css', '/app.js', '/i18n.js', '/deals.js', '/icon.svg', '/icon-192.png', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // Network first, fall back to the cached shell.
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request).then((r) => r ?? caches.match('/index.html'))),
  );
});

// Daily deal notifications (sent by scripts/notify.js).
self.addEventListener('push', (e) => {
  let m;
  try { m = e.data.json(); } catch { m = { title: 'Prospekt Radar', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Prospekt Radar', {
    body: m.body || '',
    tag: m.tag,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: m.url || '/' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) return c.focus().then((w) => (w && 'navigate' in w ? w.navigate(url) : w));
      }
      return self.clients.openWindow(url);
    }),
  );
});

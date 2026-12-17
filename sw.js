// Service worker: застосунок відкривається і без інтернету.
// При кожному оновленні файлів збільшуйте VERSION.
const VERSION = 'b4s-v2.2.1';
const SHELL = [
  './', './index.html', './style.css', './app.js', './logic.js', './config.js',
  './manifest.json', './icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Бібліотеки Firebase мають версію в URL — беремо з кешу
  if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      const copy = res.clone();
      caches.open(VERSION).then(c => c.put(req, copy));
      return res;
    })));
    return;
  }

  // Файли застосунку: спершу мережа (щоб оновлення приходили), без мережі — кеш
  if (url.origin === self.location.origin) {
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(hit => hit || caches.match('./index.html'))));
  }
  // Усе інше (Firestore, Apps Script) — напряму, без втручання
});

// ===== Пуш-нагадування (Firebase Cloud Messaging) =====
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { data: { body: e.data ? e.data.text() : '' } }; }
  const p = d.data || d.notification || d;
  e.waitUntil(self.registration.showNotification(p.title || 'БЧС', {
    body: p.body || 'Подайте план на завтра',
    icon: './icon.png', badge: './icon.png', tag: 'bcs-reminder', renotify: true,
    data: { link: p.link || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) if ('focus' in w) return w.focus();
    return self.clients.openWindow(e.notification.data?.link || './');
  })());
});

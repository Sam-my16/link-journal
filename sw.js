// Offline support for the app shell. Network first, so a new deploy shows up on
// the next load; the cache is only a fallback when offline.
// GitHub and Gemini requests are never touched.
const CACHE = 'link-journal-v1';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './manifest.webmanifest',
  './js/app.js',
  './js/ai.js',
  './js/codec.js',
  './js/github.js',
  './js/storage.js',
  './js/store.js',
  './js/webmcp.js',
  './icons/icon.svg',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE);
          // Store navigations under the page itself, without the shared ?url= query.
          await cache.put(request.mode === 'navigate' ? './index.html' : request, response.clone());
        }
        return response;
      } catch {
        const cached = await caches.match(request.mode === 'navigate' ? './index.html' : request, { ignoreSearch: true });
        return cached ?? Response.error();
      }
    })(),
  );
});

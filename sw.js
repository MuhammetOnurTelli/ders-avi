const CACHE_NAME = 'ders-avi-v16';
const PRECACHE_URLS = [
  './',
  './index.html',
  './styles/base.css',
  './styles/modes.css',
  './styles/print.css',
  './js/app.js',
  './js/state.js',
  './js/db.js',
  './js/sr.js',
  './js/audio.js',
  './js/rich.js',
  './js/ai.js',
  './js/v3.js',
  './js/bank.js',
  './js/games.js',
  './js/ui.js',
  './js/analytics.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon.ico'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;

  if (isSameOrigin && url.pathname.startsWith('/api/')) return;

  if (isSameOrigin || request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && isSameOrigin) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() =>
          caches.match(request, { ignoreSearch: request.mode === 'navigate' }).then((cached) => {
            if (cached) return cached;
            if (request.mode === 'navigate') {
              return caches.match('./index.html').then((idx) => idx || caches.match('./'));
            }
            return Response.error();
          })
        )
    );
    return;
  }

  const isStaticExternal =
    url.hostname === 'cdnjs.cloudflare.com' ||
    url.hostname === 'fonts.googleapis.com' ||
    url.hostname === 'fonts.gstatic.com';

  if (isStaticExternal) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request)
          .then((response) => {
            if (response && (response.ok || response.type === 'opaque')) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
          })
          .catch(() => Response.error());
      })
    );
  }
});

// Service worker minimal du portail famille : ne met en cache QUE les
// ressources statiques publiques. Les navigations et appels API passent
// toujours par le reseau (aucune reponse authentifiee en cache).
// app.js/app.css/pwa.js sont network-first pour qu'une mise a jour front soit
// prise en compte sans attendre un nouveau sw.js ; les icones et les polices
// (immuables) restent cache-first (repli hors ligne sur le cache pour tous).
const CACHE_NAME = 'atelier-static-v6';
const NETWORK_FIRST_ASSETS = [
  '/static/app.css',
  '/static/theme.js',
  '/static/markdown.js',
  '/static/app.js',
  '/static/pwa.js',
];
const CACHE_FIRST_ASSETS = [
  '/static/icon-192.png',
  '/static/icon-512.png',
  '/static/icon-maskable-192.png',
  '/static/icon-maskable-512.png',
  '/static/fonts/inter-variable.woff2',
  '/static/fonts/jetbrains-mono-regular.woff2',
  '/static/fonts/jetbrains-mono-bold.woff2',
];
const STATIC_ASSETS = [...NETWORK_FIRST_ASSETS, ...CACHE_FIRST_ASSETS];
const NETWORK_FIRST_PATHS = new Set(NETWORK_FIRST_ASSETS);
const CACHE_FIRST_PATHS = new Set(CACHE_FIRST_ASSETS);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => (typeof self.skipWaiting === 'function' ? self.skipWaiting() : undefined)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

function cacheResponse(cacheName, request, response) {
  if (!response || !response.ok || response.type !== 'basic') return Promise.resolve();
  const copy = response.clone();
  return caches.open(cacheName).then((cache) => cache.put(request, copy));
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!request || request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  // Seules les ressources statiques publiques sont interceptees ; les
  // navigations, pages HTML et API passent toujours par le reseau.
  if (NETWORK_FIRST_PATHS.has(url.pathname)) {
    const networkPromise = fetch(request);
    // Mise en cache en arriere-plan : un echec de cache ne doit jamais perdre
    // la reponse reseau fraiche ni rejeter waitUntil.
    event.waitUntil(
      networkPromise
        .then((response) => cacheResponse(CACHE_NAME, request, response))
        .catch(() => {}),
    );
    // Repli sur le cache uniquement si le fetch lui-meme echoue : une reponse
    // non-ok (ex. 500) est renvoyee telle quelle, sans repli ni mise en cache.
    event.respondWith(
      networkPromise.then(
        (response) => response,
        () =>
          caches.match(request).then((cached) => {
            if (cached) return cached;
            throw new Error('offline');
          }),
      ),
    );
    return;
  }
  if (!CACHE_FIRST_PATHS.has(url.pathname)) return;
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) =>
        cacheResponse(CACHE_NAME, request, response)
          .catch(() => {})
          .then(() => response),
      );
    }),
  );
});

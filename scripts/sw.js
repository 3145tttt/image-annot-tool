const scope = self.registration.scope;
const prefix = 'segmentation:' + scope + ':';
const cacheName = prefix + version;
const assets = new Set(files.map((path) => new URL(path, scope).href));

self.addEventListener('install', (event) => {
  // Новая версия должна целиком установиться до замены рабочей копии.
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) =>
        cache.addAll(Array.from(assets, (url) => new Request(url, { cache: 'reload' }))),
      ),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(prefix) && name !== cacheName) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (!url.href.startsWith(scope)) return;
  url.search = '';
  if (url.href === scope) url.pathname += 'index.html';
  if (!assets.has(url.href)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      return (await cache.match(url.href)) ?? fetch(event.request);
    })(),
  );
});

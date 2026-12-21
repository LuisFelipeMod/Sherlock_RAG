// Increment this version when the offline files change.
const cachePrefix = 'sherlock-pwa-offline-';
const cacheName = cachePrefix + 'v1';
const offlinePage = '/offline.html';
const offlineAssets = [offlinePage, '/offline.css', '/icons/sherlock-192.png'];
const panelRoutes = new Set(['/', '/index.html', '/chat', '/chat/', '/dispositivos', '/dispositivos/', '/mcp-tools', '/mcp-tools/', '/documentos', '/documentos/']);

self.addEventListener('install', (event) => {
  const files = offlineAssets.map((path) => new Request(path, {
    cache: 'reload', credentials: 'omit', redirect: 'error',
  }));
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(files)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith(cachePrefix) && name !== cacheName)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function openPanel(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const offline = await caches.match(offlinePage, { cacheName });
    if (offline) return offline;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const { origin, pathname, search } = new URL(request.url);
  if (origin !== self.location.origin) return;
  if (request.mode === 'navigate' && panelRoutes.has(pathname)) {
    event.respondWith(openPanel(request));
  } else if (!search && offlineAssets.includes(pathname)) {
    event.respondWith(caches.match(request, { cacheName }).then((cached) => cached ?? fetch(request)));
  }
});

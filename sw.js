'use strict';

// Everything in the guide, including the PDF, is embedded in a single document.
// Scope both requests and cache names to this project on the shared Pages origin.
const root = self.registration.scope;
const cacheName = 'milano-guide:' + root;
const pagePaths = new Set([root, root + 'index.html']);
const assets = new Set([
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png'
].map(path => root + path));

function revision(response) {
  return response?.headers.get('ETag') || response?.headers.get('Last-Modified');
}

// Coalesce simultaneous opens and update checks. Only replace a good offline
// copy after a complete HTML response has arrived.
let refreshing;
async function downloadGuide(replacedClient) {
  const response = await fetch(root, { cache: 'no-cache', redirect: 'error' });
  if (response.status !== 200 || !response.headers.get('Content-Type')?.includes('text/html')) {
    throw new Error('Guide unavailable');
  }
  const cache = await caches.open(cacheName);
  const previous = await cache.match(root);
  const version = revision(response);
  if (previous && version && revision(previous) === version) return previous;

  const documentText = await response.clone().text();
  if (!documentText.includes('id="results"') || !documentText.includes('</html>')) {
    throw new Error('Incomplete guide');
  }
  await cache.put(root, response.clone());
  if (previous && (version || documentText !== await previous.text())) {
    const windows = await self.clients.matchAll({ type: 'window' });
    for (const client of windows) {
      // A navigating tab is already receiving this document.
      if (client.id !== replacedClient) client.postMessage('milano:updated');
    }
  }
  return response;
}

function refresh(replacedClient) {
  if (!refreshing) refreshing = downloadGuide(replacedClient).finally(() => { refreshing = undefined; });
  return refreshing.then(response => response.clone());
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assets].map(url => new Request(url, { cache: 'no-cache' })));
    await refresh();
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

// Check only the headers while the app stays open. GitHub Pages supplies an
// ETag, so editing index.html doesn't require bumping a cache version in sw.js.
async function checkForChanges() {
  const cached = await (await caches.open(cacheName)).match(root);
  const head = await fetch(root, { method: 'HEAD', cache: 'no-store', redirect: 'error' });
  if (head.ok && (!cached || !revision(head) || revision(head) !== revision(cached))) {
    await refresh();
  }
}

self.addEventListener('message', event => {
  if (event.data === 'milano:check') {
    event.waitUntil(checkForChanges().catch(() => { /* Retry on the next online check. */ }));
  }
});

async function serveGuide(update) {
  const cached = await caches.match(root, { cacheName }).catch(() => undefined);
  if (!cached) return update.catch(() => fetch(root, { cache: 'no-cache' }));
  // A weak connection should not block opening an already saved guide.
  let timer;
  try {
    return await Promise.race([
      update,
      new Promise(resolve => { timer = setTimeout(() => resolve(cached), 4500); })
    ]);
  } catch {
    return cached;
  } finally {
    clearTimeout(timer);
  }
}

async function serveAsset(request) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) {
      await caches.open(cacheName).then(cache => cache.put(request, response.clone())).catch(() => {});
      return response;
    }
  } catch { /* Use the installed icon or manifest below. */ }
  return (await caches.match(request, { cacheName })) || Response.error();
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const path = url.origin + url.pathname;
  if (request.mode === 'navigate' && pagePaths.has(path)) {
    const update = refresh(event.replacesClientId);
    event.waitUntil(update.catch(() => {}));
    event.respondWith(serveGuide(update));
  } else if (assets.has(request.url)) {
    event.respondWith(serveAsset(request));
  }
});

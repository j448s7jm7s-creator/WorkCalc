const scope = self.registration.scope;
// Keep the historic prefix so updates can retire caches of the previous release.
const cachePrefix = `shopdraw:${scope}:`;
const cacheName = cachePrefix + REVISION;
const index = new URL("index.html", scope).href;
const urls = new Map(ASSETS.map(([asset, integrity]) => [new URL(asset, scope).href, integrity]));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      await cache.addAll([...urls].map(([url, integrity]) => new Request(url, { cache: "reload", integrity })));
    } catch (error) {
      await caches.delete(cacheName);
      throw error;
    }
  })());
});

// The default waiting phase leaves every open editor on the previous release.
self.addEventListener("message", event => {
  const reply = event.ports[0];
  const requester = event.source;
  if (event.data !== "activate-update" || !reply || !requester?.url.startsWith(scope)) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (windows.some(client => client.url.startsWith(scope) && client.id !== requester.id)) {
      reply.postMessage("other-windows");
      return;
    }
    // Resolve the message event while activation is pending. Keeping this
    // event alive until skipWaiting resolves can leave the worker installed.
    void self.skipWaiting().catch(() => {});
    reply.postMessage("activating");
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(cachePrefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (event.request.mode === "navigate") {
    url.search = "";
    url.hash = "";
  }
  const asset = url.href === scope ? index : url.href;
  if (!urls.has(asset)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(asset) ?? fetch(new Request(asset, { integrity: urls.get(asset) }));
  })());
});

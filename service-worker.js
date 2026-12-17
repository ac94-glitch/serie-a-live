// Change the release and the asset query strings together for each shell update.
const prefix = "calcio-live:" + self.registration.scope + ":";
const cacheName = prefix + "3181";
const absolute = path => new URL(path, self.registration.scope).href;
const entry = absolute("index.html");
const assets = new Set([
  "style.css?v=3180", "cups.js?v=1", "competition-logos.js?v=1", "app.js?v=3181", "comparison.js?v=3171", "motion.js?v=2", "push.js?v=22", "manifest.json",
  ...[32,180,192,512].map(size => "calcio-live-icon-" + size + ".png")
].map(absolute));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([entry, ...assets].map(url => new Request(url, {cache:"reload"})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const release = url.searchParams.get("release");
  url.search = "";
  const navigation = request.mode === "navigate" &&
    (url.href === self.registration.scope || url.href === entry);
  if (!navigation && !assets.has(request.url)) return;

  // API requests, notification preferences and subscriptions never enter this cache.
  event.respondWith((async () => {
    const cached = await caches.match(navigation ? entry : request.url, {cacheName})
      .catch(() => undefined);
    // A versioned link or a forced reload can explicitly request a newer shell.
    // Normal launches use the HTML installed together with this worker's assets.
    if (cached && (!navigation || (!release && request.cache !== "reload" && request.cache !== "no-cache"))) return cached;
    try {
      const response = await fetch(request);
      return cached && response.status >= 500 ? cached : response;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  })());
});

self.addEventListener("push", event => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    return;
  }
  if (!payload?.title) return;
  const isMatch = /^\d{1,20}$/.test(String(payload.matchId));
  if (!isMatch && payload.type !== "test") return;
  const scope = self.registration.scope;
  const url = new URL(scope);
  if (isMatch) {
    url.searchParams.set("match", String(payload.matchId));
    if (typeof payload.league === "string") url.searchParams.set("league", payload.league);
  }

  event.waitUntil((async () => {
    await self.registration.showNotification(payload.title, {
      body: payload.body || "",
      icon: new URL("calcio-live-icon-192.png", scope).href,
      tag: payload.tag,
      data: { url: url.href }
    });
    if (payload.type === "test" && payload.receipt) {
      await fetch("https://serie-a-live-push.alessio-canniz.workers.dev/notifications/test/receipt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ receipt: payload.receipt })
      }).catch(() => {});
    }
  })());
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const scope = self.registration.scope;
  const url = event.notification.data?.url;
  if (typeof url !== "string" || !url.startsWith(scope)) return;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const window = windows.find(client => client.url.startsWith(scope));
    if (window) {
      const current = await window.navigate(url).catch(() => null);
      if (current) return current.focus();
    }
    return self.clients.openWindow(url);
  })());
});

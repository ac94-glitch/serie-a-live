self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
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

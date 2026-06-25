// Minimal service worker — caches the static shell only. Health data (the chat itself)
// is NEVER cached: /chat is a POST and is always fetched live.
const SHELL = ["/app", "/app/styles.css", "/app/app.js", "/app/auth.js", "/app/manifest.webmanifest"];
const CACHE = "dp-shell-v16";

self.addEventListener("install", (e) => {
  // Take over immediately instead of waiting for every tab to close — so a new deploy applies
  // on the next load, not "eventually".
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
});

self.addEventListener("activate", (e) => {
  // Delete stale caches from previous versions, then claim open pages so they use this worker now.
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only serve GETs to the static shell from cache; everything else goes to the network.
  if (e.request.method === "GET" && url.pathname.startsWith("/app")) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});

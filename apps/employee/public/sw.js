// Minimal service worker — caches the static shell only. Health data (the chat itself)
// is NEVER cached: /chat is a POST and is always fetched live.
const SHELL = ["/app", "/app/styles.css", "/app/app.js", "/app/auth.js", "/app/manifest.webmanifest"];
const CACHE = "dp-shell-v15";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // Only serve GETs to the static shell from cache; everything else goes to the network.
  if (e.request.method === "GET" && url.pathname.startsWith("/app")) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
  }
});

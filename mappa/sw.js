/* Giro Mappe — service worker: l'app si apre anche senza rete.
 * Mappe, ricerca e percorsi richiedono comunque la connessione. */
const CACHE = "giro-mappe-v8";
const SHELL = [
  "./", "index.html", "style.css?v=10", "app.js?v=10", "config.js", "manifest.webmanifest",
  "vendor/maplibre-gl.js", "vendor/maplibre-gl.css",
  "icons/icon.svg", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // rete prima (per avere sempre l'ultima versione), cache se offline
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok && url.pathname.includes("/mappa/")) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match("index.html")))
  );
});

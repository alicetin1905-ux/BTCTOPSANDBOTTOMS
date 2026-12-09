// Offline-cache: alles eerst van het netwerk (nieuwste versie), bij geen verbinding uit de cache.
const CACHE = "btc-cyclus-v27";
const CORE = ["./", "index.html", "style.css", "app.js", "bot.js", "manifest.json", "icon.svg",
  "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js",
  "https://cdn.jsdelivr.net/npm/chartjs-plugin-annotation@3.0.1/dist/chartjs-plugin-annotation.min.js",
  "https://cdn.jsdelivr.net/npm/hammerjs@2.0.8/hammer.min.js",
  "https://cdn.jsdelivr.net/npm/chartjs-plugin-zoom@2.0.1/dist/chartjs-plugin-zoom.min.js"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  // live marktdata (Bybit, Binance, CoinGecko) nooit via de service worker: rechtstreeks naar het netwerk
  if (e.request.method !== "GET" || /coingecko|bybit|binance|githubusercontent/.test(url.hostname)) return;
  if (url.pathname.includes("/data/")) {
    const key = url.origin + url.pathname;  // zonder ?t= cache-buster
    e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(CACHE).then((ca) => ca.put(key, c)); return r; })
      .catch(() => caches.match(key)));
    return;
  }
  if (url.origin === location.origin) { // eigen bestanden: altijd eerst de nieuwste versie, offline uit cache
    // cache: "no-cache" = altijd even bij de server checken (anders kan de browser tot 10 min een oude app.js geven)
    e.respondWith(fetch(url.href, { cache: "no-cache" }).then((r) => { const c = r.clone(); caches.open(CACHE).then((ca) => ca.put(e.request, c)); return r; })
      .catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request).then((m) => m || fetch(e.request)));
});

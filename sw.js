/* Shiki の Service Worker：一度開いた画面を端末に控え、圏外でも開けるようにする。
 * 新しい版を出したら CACHE_NAME の番号を上げる。 */
const CACHE_NAME = "shiki-v3.0.1";
const APP_SHELL = [
  "./",
  "./index.html",
  "./css/tailwind.css",
  "./css/app.css",
  "./js/app.js",
  "./gas/Code.gs",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];
const NETWORK_TIMEOUT_MS = 3500;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("shiki-") && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 同じサイトの GET だけを扱う（スプレッドシートとのやりとりには触らない）。
 * まずネットから取り、電波が弱くて遅いときや圏外のときは控えを使う。 */
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const fromNetwork = fetch(req)
        .then((res) => {
          if (res && res.ok) cache.put(req.mode === "navigate" ? "./index.html" : req, res.clone());
          return res;
        })
        .catch(() => null);
      const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
      const first = await Promise.race([fromNetwork, timeout]);
      if (first) return first;
      const cached =
        (await cache.match(req, { ignoreSearch: true })) || (req.mode === "navigate" ? await cache.match("./index.html") : null);
      if (cached) return cached;
      const late = await fromNetwork;
      return late || new Response("オフラインです", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    })()
  );
});

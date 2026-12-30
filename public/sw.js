// Service worker: lets the app open without a connection.
// Only the app's own files are stored. Accounts and other people's trees are
// never cached here.
importScripts("/queue.js");

const CACHE = "app-v1";
const FILES = [
  "/", "/login.html", "/register.html", "/styles.css", "/town.js", "/queue.js",
  "/pwa.js", "/app.js", "/auth.js", "/favicon.svg", "/manifest.webmanifest",
  "/fonts/bricolage-grotesque.woff2", "/icons/icon-192.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((f) => new Request(f, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// Newest version from the network, or the stored copy if the network fails or
// takes more than 4 seconds, as it often does on a weak signal.
async function appFile(request, path) {
  const cache = await caches.open(CACHE);
  const stored = await cache.match(path);
  const fresh = fetch(request).then(async (res) => {
    if (!res.ok) return stored || res;
    await cache.put(path, res.clone());
    return res;
  });
  if (!stored) return fresh;
  const slow = new Promise((resolve) => setTimeout(resolve, 4000, stored));
  return Promise.race([fresh.catch(() => stored), slow]);
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  const path = url.pathname === "/index.html" ? "/" : url.pathname;
  if (FILES.includes(path)) event.respondWith(appFile(event.request, path));
});

// Android wakes this up when the signal returns, even if the app is closed.
self.addEventListener("sync", (event) => {
  if (event.tag !== "send-trees") return;
  event.waitUntil(
    (async () => {
      const { sent, stopped } = await treeQueue.sendAll();
      const pages = await self.clients.matchAll();
      pages.forEach((page) => page.postMessage({ type: "trees-sent", sent }));
      // Throwing asks the phone to try again later.
      if (stopped === "offline") throw new Error("Still offline");
    })()
  );
});

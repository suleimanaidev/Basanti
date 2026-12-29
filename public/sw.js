/* Basanti service worker
 * - Caches static assets only (Next chunks, images, fonts, icons, manifest).
 * - Never caches /api/* (auth/password, chat, TTS) or HTML navigations.
 * - Shows /offline.html when a navigation fails while offline.
 * - Updates cleanly: sw.js is served no-store, new workers skipWaiting(),
 *   claim clients, and delete old static caches on activate.
 *   Bump VERSION when you want to purge the previous static asset cache.
 */
const VERSION = "v3";
const STATIC_CACHE = `basanti-static-${VERSION}`;
const OFFLINE_URL = "/offline.html";

const PRECACHE_URLS = [
  OFFLINE_URL,
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "reload" });
            if (res.ok) await cache.put(url, res);
          } catch {
            /* retry at runtime if install happens while offline */
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("basanti-static-") && key !== STATIC_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

function isCacheableStatic(url) {
  if (url.pathname === "/sw.js" || url.pathname === OFFLINE_URL) return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (url.pathname.startsWith("/_next/static/")) return true;
  if (url.pathname.startsWith("/_next/image")) return true;
  if (url.pathname.startsWith("/icons/")) return true;
  return /\.(?:png|jpe?g|webp|avif|svg|ico|woff2?|css|js)$/i.test(url.pathname);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // In local dev never serve stale cached chunks (Turbopack reuses URLs across
  // rebuilds); let every request hit the network.
  if (self.location.hostname === "localhost" || self.location.hostname === "127.0.0.1") return;

  // Navigations: always network (fresh HTML after every deploy), offline page
  // only when the network is unavailable. Never cache HTML documents.
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          return await fetch(req);
        } catch {
          const offline = await caches.match(OFFLINE_URL);
          return (
            offline ||
            new Response("You are offline.", {
              status: 503,
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            })
          );
        }
      })()
    );
    return;
  }

  // API routes (passwords, chat, TTS) are network-only and never cached.
  if (!isCacheableStatic(url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(STATIC_CACHE);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      } catch {
        return new Response("", { status: 504, statusText: "Offline" });
      }
    })()
  );
});

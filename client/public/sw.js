// StickerHub service worker (M-10) — minimal, safe, offline app shell.
//
// Rules:
// - Only same-origin GET requests are handled; everything else passes
//   through untouched (including all cross-origin requests).
// - NEVER cached: /api/*, /files/*, and any request carrying an
//   Authorization header (authenticated / user-data traffic).
// - Cache-first: /assets/* (content-hashed), /icons/*, /manifest.webmanifest,
//   /og-image.jpg, /favicon.ico.
// - Network-first for navigations; if the network fails, serve the cached
//   app shell ("/") as the offline fallback.
// - Cache name is versioned; old caches are deleted on activate.

const CACHE_NAME = "stickerhub-v34";
const APP_SHELL = "/";

const STATIC_CACHE_PATHS = [
  "/manifest.webmanifest",
  "/og-image.jpg",
  "/favicon.ico",
];

function isCacheableStatic(url) {
  if (url.pathname.startsWith("/assets/")) return true;
  if (url.pathname.startsWith("/icons/")) return true;
  return STATIC_CACHE_PATHS.includes(url.pathname);
}

self.addEventListener("install", (event) => {
  // Activate promptly so the new worker takes over without a reload wait.
  // No pre-caching here: the shell and statics populate on first fetch,
  // so a failed install can never leave a half-seeded cache behind.
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Only handle same-origin GET requests; pass everything else through.
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API, user files, or authenticated requests.
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/files/")) return;
  if (request.headers.has("Authorization")) return;

  // Navigations: network-first, cached app shell as offline fallback.
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(APP_SHELL, response.clone());
          }
          return response;
        } catch {
          const cached = await caches.match(APP_SHELL);
          if (cached) return cached;
          return new Response(
            "<!doctype html><title>StickerHub</title><h1>StickerHub</h1><p>You are offline. Please reconnect and try again.</p>",
            { headers: { "Content-Type": "text/html; charset=utf-8" } },
          );
        }
      })(),
    );
    return;
  }

  // Versioned static assets: cache-first.
  if (isCacheableStatic(url)) {
    event.respondWith(
      (async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      })(),
    );
    return;
  }

  // Everything else (e.g. /, robots.txt, sitemap.xml): network, no caching.
});

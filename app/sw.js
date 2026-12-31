/* Verda — minimal offline app-shell cache for remote industrial sites with
   patchy connectivity. Caches the static shell on install; falls back to
   cache when the network is unavailable. Data itself lives in localStorage
   and is already offline-first (no network round-trip required to use it). */

const CACHE_NAME = "verda-shell-v15";
const SHELL_FILES = [
  "./index.html",
  "./styles.css",
  "./app.js",
  "./config.js",
  "./api.js",
  "./qr.js",
  "./data.js",
  "./ehsq.js",
  "./duties.js",
  "./visuals.js",
  "./tasks.js",
  "./assistant.js",
  "./ai.js",
  "./map.js",
  "./legal.js",
  "./vendor/leaflet/leaflet.js",
  "./vendor/leaflet/leaflet.css",
  "./fonts/plex-sans-400.woff2",
  "./fonts/plex-sans-500.woff2",
  "./fonts/plex-sans-600.woff2",
  "./fonts/plex-sans-700.woff2",
  "./fonts/plex-mono-400.woff2",
  "./fonts/plex-mono-500.woff2",
  "./fonts/plex-mono-600.woff2",
  "./manifest.webmanifest",
  "./img/quarry.webp",
  "./img/inspector.webp",
  "./img/community.webp",
  "./img/water.webp",
  "./img/factory.webp"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_FILES)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  // Only same-origin requests are ours to cache. A third-party CDN request
  // (the map library, a font) must go straight to the network: intercepting
  // it only lets us turn its failure into a different failure, and the 504 we
  // would return is console noise that hides real errors.
  if (new URL(event.request.url).origin !== self.location.origin) return;
  // The API shares this address when the server hosts the app. Its answers are
  // one team's private records: never keep them, never replay old ones.
  // The address Claude's sign-in passes through is the server's too.
  if (/^\/(api|oauth|mcp|\.well-known)(\/|$)/.test(new URL(event.request.url).pathname)) return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => {
        if (cached) return cached;
        // Only a page navigation may fall back to the app shell. Serving
        // index.html for a missed script or style request hands HTML to a
        // JS/CSS parser ("Unexpected token '<'") and breaks the whole app.
        if (event.request.mode === "navigate") return caches.match("./index.html");
        return new Response("", { status: 504, statusText: "Offline and not cached" });
      }))
  );
});

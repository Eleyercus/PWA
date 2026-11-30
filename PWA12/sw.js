// =====================================================================
// Ruta Segura · Service Worker
// - install  : precarga el App Shell (todo lo necesario para abrir la app sin red)
// - activate : borra cachés de versiones anteriores
// - fetch    : dos estrategias
//      * Cache First   -> App Shell (HTML, CSS, JS, íconos, Leaflet) y teselas del mapa
//      * Network First -> datos JSON (data/puntos-base.json): se prefiere lo más nuevo,
//                         y si no hay red se usa la última copia guardada
// =====================================================================

const VERSION = "v1";
const CACHE_SHELL = "ruta-shell-" + VERSION;   // App Shell
const CACHE_DATOS = "ruta-datos-" + VERSION;   // JSON (Network First)
const CACHE_MAPA = "ruta-mapa";                // teselas del mapa (sin versión: no se pierden al actualizar)
const MAX_TESELAS = 3000;                      // límite para no llenar el teléfono

const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./css/styles.css",
  "./js/db.js",
  "./js/mapa.js",
  "./js/app.js",
  "./vendor/leaflet/leaflet.css",
  "./vendor/leaflet/leaflet.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./data/puntos-base.json",
];

// ---------- INSTALL: precarga del App Shell ----------
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_SHELL)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()) // la versión nueva toma el control sin esperar
  );
});

// ---------- ACTIVATE: limpieza de cachés viejas ----------
self.addEventListener("activate", (event) => {
  const vigentes = [CACHE_SHELL, CACHE_DATOS, CACHE_MAPA];
  event.waitUntil(
    caches.keys()
      .then((nombres) => Promise.all(
        nombres.filter((n) => !vigentes.includes(n)).map((n) => caches.delete(n))
      ))
      .then(() => self.clients.claim())
  );
});

// ---------- FETCH: elegir estrategia según la petición ----------
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;                 // POST de sincronización: directo a la red
  const url = new URL(req.url);

  // 1) Teselas del mapa (OpenStreetMap) -> Cache First
  if (url.hostname.endsWith("tile.openstreetmap.org")) {
    event.respondWith(cacheFirst(req, CACHE_MAPA, true));
    return;
  }

  if (url.origin !== self.location.origin) return;  // otros dominios: sin intervenir
  if (url.pathname.includes("/api/")) return;       // API de sincronización: nunca se cachea

  // 2) Datos JSON -> Network First
  if (url.pathname.endsWith(".json") && url.pathname.includes("/data/")) {
    event.respondWith(networkFirst(req, CACHE_DATOS));
    return;
  }

  // 3) Navegación (abrir la app / F5) -> App Shell
  if (req.mode === "navigate") {
    event.respondWith(
      caches.match("./index.html").then((r) => r || fetch(req))
    );
    return;
  }

  // 4) Resto de archivos propios -> Cache First
  event.respondWith(cacheFirst(req, CACHE_SHELL, false));
});

// Cache First: si está en caché se responde de inmediato; si no, se pide a la red y se guarda.
async function cacheFirst(req, nombreCache, esTesela) {
  const cache = await caches.open(nombreCache);
  const guardada = await cache.match(req);
  if (guardada) return guardada;
  try {
    const resp = await fetch(req);
    if (resp.ok) {
      await cache.put(req, resp.clone());
      if (esTesela) recortarCache(cache, MAX_TESELAS);
    }
    return resp;
  } catch (err) {
    // Sin red y sin copia: una tesela vacía no rompe el mapa.
    if (esTesela) return new Response("", { status: 504, statusText: "Offline" });
    return Response.error();
  }
}

// Network First: se intenta la red; si falla, se usa la última copia del caché.
async function networkFirst(req, nombreCache) {
  const cache = await caches.open(nombreCache);
  try {
    const resp = await fetch(req, { cache: "no-store" });
    if (resp.ok) await cache.put(req, resp.clone());
    return resp;
  } catch (err) {
    const guardada = (await cache.match(req)) || (await caches.match(req)); // también busca en el App Shell
    return guardada || new Response("[]", { headers: { "Content-Type": "application/json" } });
  }
}

// Borra las teselas más antiguas cuando se pasa del límite.
async function recortarCache(cache, maximo) {
  const claves = await cache.keys();
  for (let i = 0; i < claves.length - maximo; i++) await cache.delete(claves[i]);
}

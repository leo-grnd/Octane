// Octane service worker — network-first pour le shell (déploiements visibles
// sans unregister manuel), réseau puis cache pour les données précalculées, et
// aucune interception des autres domaines (APIs, tuiles, mesure d'audience).
// Bump VERSION à chaque release pour invalider le cache.
const VERSION = 'octane-v67';
// URL canoniques, sans « .html » : Cloudflare redirige /page.html vers /page,
// et une réponse redirigée mise en cache ne peut pas servir une navigation.
const SHELL = [
  './',
  './theme-init.js',
  './site.js',
  './backdrop.webp',
  './fonts/archivo.css',
  './fonts/archivo-latin.woff2',
  './vendor/leaflet/leaflet.css',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet.markercluster/MarkerCluster.css',
  './vendor/leaflet.markercluster/MarkerCluster.Default.css',
  './vendor/leaflet.markercluster/leaflet.markercluster.js',
  './design-system.css',
  './style.css',
  './core.js',
  './app.js',
  './electrique',
  './electrique.css',
  './electrique.js',
  './ev-tarifs.js',
  './tempo.js',
  './recharge.js',
  './borne-maison',
  './borne-maison.css',
  './borne-maison.js',
  './comment-ca-marche',
  './comment-ca-marche.css',
  './comment-ca-marche.js',
  './mentions-legales',
  './mentions-legales.css',
  './favicon.svg',
  './apple-touch-icon.png',
  './icons/icon-192.png',
  './manifest.webmanifest'
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL).catch(() => null)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k !== VERSION).map(k => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Autres domaines (prix, bornes, couleur Tempo, géocodage, tuiles, routage,
  // mesure d'audience) : ni interceptés ni mis en cache, le navigateur les
  // appelle directement. Une requête interceptée part du service worker, sous
  // la CSP qu'il a reçue à son installation : un domaine ajouté ensuite à la
  // CSP y restait bloqué tant que l'ancien service worker tournait.
  if (url.origin !== self.location.origin) return;

  // API du Worker : réponses personnelles ou éphémères, jamais mises en cache.
  if (url.pathname.startsWith('/api/')) return;

  // Données précalculées (marques OSM, noms officiels des stations) : toujours
  // frais côté réseau, fallback cache si offline. Évite de servir un 404 figé
  // après redeploy.
  if (url.pathname.includes('/data/')) {
    e.respondWith(
      caches.open(VERSION).then(cache =>
        fetch(req).then(res => {
          if (res.ok) cache.put(req, res.clone()).catch(() => {});
          return res;
        }).catch(() => cache.match(req))
      )
    );
    return;
  }

  // Shell (pages, scripts, styles, police, Leaflet : tout est servi par le
  // site) → network-first avec fallback cache pour l'offline. Garantit qu'un
  // push se propage au prochain reload, sans avoir à unregister le SW
  // manuellement côté client.
  e.respondWith(
    fetch(req).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req))
  );
});

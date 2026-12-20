// Cache de la app para que abra sin conexión después de la primera visita.
const CACHE = 'radar-editor-v5';
const ARCHIVOS = [
  './', './index.html', './app.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png',
  './img/stickers/mano-celular-sticker.png',
  './fondos/defensas-oscuro-horizontal.jpg', './fondos/defensas-oscuro-vertical.jpg',
  './fondos/pymes-claro-horizontal.jpg', './fondos/pymes-claro-vertical.jpg',
  './model/rvm.onnx',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then((r) => r || fetch(e.request).then((resp) => {
      if (resp.ok && new URL(e.request.url).origin === self.location.origin) {
        const copia = resp.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copia));
      }
      return resp;
    }))
  );
});

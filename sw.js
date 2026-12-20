// Caché de la app. La app (HTML, JS, manifest) se pide primero a la red, así una copia instalada
// siempre recibe la versión nueva. Si no hay conexión, usa la copia guardada.
// Los archivos pesados (modelo, fondos, íconos, stickers) van primero a la caché.
const CACHE = 'radar-editor-v26';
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

const esAppShell = (url) => /\.(html|js|mjs|webmanifest|css)$/.test(url.pathname) || url.pathname.endsWith('/');

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const mismoOrigen = url.origin === self.location.origin;

  if (mismoOrigen && esAppShell(url)) {
    // red primero: si hay conexión, siempre la versión nueva; si no, la guardada
    e.respondWith(
      fetch(e.request).then((resp) => {
        if (resp.ok) caches.open(CACHE).then((c) => c.put(e.request, resp.clone()));
        return resp;
      }).catch(() => caches.match(e.request))
    );
    return;
  }

  // archivos pesados: caché primero
  e.respondWith(
    caches.match(e.request).then((r) => r || fetch(e.request).then((resp) => {
      if (resp.ok && mismoOrigen) {
        const copia = resp.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copia));
      }
      return resp;
    }))
  );
});

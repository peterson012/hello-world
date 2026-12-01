// Service worker do Rótulo: deixa o app abrir offline.
const VERSION = 'rotulo-v1.0.0';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
];
const RUNTIME = 'rotulo-runtime';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== RUNTIME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // API do Open Food Facts: sempre rede (o app guarda os produtos localmente)
  if (url.hostname === 'world.openfoodfacts.org') return;

  // Arquivos do próprio app: responde do cache e atualiza em segundo plano
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(VERSION).then(async cache => {
        const cached = await cache.match(req, { ignoreSearch: true });
        const network = fetch(req).then(res => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        }).catch(() => null);
        if (cached) { event.waitUntil(network); return cached; }
        const res = await network;
        return res || (req.mode === 'navigate' ? cache.match('./index.html') : Response.error());
      })
    );
    return;
  }

  // Bibliotecas (leitor de código, OCR + idioma) e fotos dos produtos: cache primeiro
  if (/(^|\.)jsdelivr\.net$|tessdata|openfoodfacts\.org$/.test(url.hostname)) {
    event.respondWith(
      caches.open(RUNTIME).then(async cache => {
        const cached = await cache.match(req);
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
        return res;
      })
    );
  }
});

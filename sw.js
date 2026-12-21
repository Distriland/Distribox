// Distribox service worker: deixa a vitrine e as imagens funcionando sem internet.
const SHELL = 'dbx-shell-v11';
const IMG_CACHE = 'dbx-imgs';
const FILES = ['./', 'index.html', 'app.js', 'app.css', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'logo.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('dbx-shell-') && k !== SHELL) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Imagens do catalogo: sempre do aparelho primeiro.
  if (/\/catalogo\/(img|th)\/[a-f0-9]+\.webp$/.test(url.pathname)) {
    e.respondWith((async () => {
      const cache = await caches.open(IMG_CACHE);
      const hit = await cache.match(url.href, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      return res;
    })());
    return;
  }

  // Arquivos da propria vitrine: usa o guardado e atualiza em segundo plano.
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const key = req.mode === 'navigate' ? 'index.html' : req;
      const hit = await cache.match(key, { ignoreSearch: true });
      const net = fetch(req.url, { cache: 'no-cache' }).then((res) => {
        if (res.ok && res.type === 'basic') cache.put(key, res.clone());
        return res;
      }).catch(() => null);
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || new Response('Sem internet', { status: 503 });
    })());
  }
});

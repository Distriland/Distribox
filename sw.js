// Distribox service worker: deixa a vitrine e as imagens funcionando sem internet.
// VERSAO é trocada a cada publicação (publicar.sh); a vitrine aberta percebe e recarrega sozinha.
const VERSAO = '25';
const SHELL = 'dbx-shell-v' + VERSAO;
const IMG_CACHE = 'dbx-imgs';
const FILES = ['index.html', 'app.js', 'app.css', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'logo.png'];

self.addEventListener('install', (e) => {
  // ?v= fura o cache do GitHub Pages, garantindo os arquivos novos de verdade.
  e.waitUntil((async () => {
    const c = await caches.open(SHELL);
    for (const f of FILES) {
      const res = await fetch(new Request(f + '?v=' + VERSAO, { cache: 'reload' }));
      if (!res.ok) throw new Error('falhou ' + f);
      await c.put(f === './' ? 'index.html' : f, res);
    }
    await self.skipWaiting();
  })());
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

  // Arquivos da propria vitrine: sempre do aparelho (abre na hora, funciona offline).
  // Versões novas chegam pelo service worker novo, nunca no meio do uso.
  if (url.origin === self.location.origin && !url.pathname.endsWith('/version.json')) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const key = req.mode === 'navigate' ? 'index.html' : req;
      const hit = await cache.match(key, { ignoreSearch: true });
      if (hit) return hit;
      try { return await fetch(req); } catch (_) { return new Response('Sem internet', { status: 503 }); }
    })());
  }
});

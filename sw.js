// VoiceReader service worker: offline app shell + cached CDN libraries.
const VERSION = 'vr-1.1.0';
const SHELL_CACHE = 'vr-shell-' + VERSION;
const CDN_CACHE = 'vr-cdn-v1';           // pdf.js, jszip, onnxruntime, piper wasm (versioned URLs, safe to keep)
const KEEP = [SHELL_CACHE, CDN_CACHE, 'vr-engine-v1', 'vr-voices-v1'];

const SHELL = [
  './', './index.html', './app.js', './config.js', './tts-worker.js', './styles.css', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png',
];
// Small libraries cached up-front so PDF import and voice-pack export work offline from day one.
const CDN_PRECACHE = [
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
];
const CDN_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL_CACHE);
    await shell.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })));
    const cdn = await caches.open(CDN_CACHE);
    await Promise.all(CDN_PRECACHE.map(async (u) => {
      if (await cdn.match(u)) return;
      try { const r = await fetch(u, { mode: 'cors' }); if (r.ok) await cdn.put(u, r); }
      catch (err) { try { await cdn.put(u, await fetch(u, { mode: 'no-cors' })); } catch (e2) {} }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('vr-') && !KEEP.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // App shell: serve from cache instantly, refresh in the background.
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const isNav = req.mode === 'navigate';
      const key = isNav ? './index.html' : req;
      const cached = await cache.match(key, { ignoreSearch: isNav });
      const net = fetch(req).then((r) => { if (r && r.ok && !isNav) cache.put(req, r.clone()); if (r && r.ok && isNav) cache.put('./index.html', r.clone()); return r; }).catch(() => null);
      if (cached) { e.waitUntil(net); return cached; }
      return (await net) || (isNav ? cache.match('./index.html') : Response.error());
    })());
    return;
  }

  // CDN libraries (incl. large wasm/data): cache-first, store on first use (opaque responses too).
  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const hit = await caches.match(req.url);
      // an opaque copy can't satisfy a CORS request (module scripts, fetch) - refetch if we can
      if (hit && !(hit.type === 'opaque' && req.mode === 'cors')) return hit;
      try {
        const r = await fetch(req);
        if (r && (r.ok || r.type === 'opaque')) { const copy = r.clone(); e.waitUntil(caches.open(CDN_CACHE).then((c) => c.put(req.url, copy)).catch(() => {})); }
        return r;
      } catch (err) {
        if (hit) return hit;
        throw err;
      }
    })());
  }
  // Everything else (e.g. voice model downloads from huggingface) goes straight to the network;
  // the app stores voice models in its own cache.
});

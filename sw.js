// Service worker: keeps the whole app (code, dictionary, phrasebook, speech engine
// runtime) available offline. Speech model weights are cached separately by
// transformers.js in the "transformers-cache" store.
const VERSION = 'lia-v1.3.0';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/dict.js', 'js/translate.js', 'js/text.js', 'js/speech.js', 'js/tts.js', 'js/store.js', 'js/whisper-worker.js', 'js/piper.js',
  'js/voicedb.js', 'js/learn.js', 'js/voices.js', 'js/zip.js', 'js/ocr.js', 'js/listen.js', 'js/summary.js', 'js/readiness.js', 'js/guide.js',
  'assets/selftest/en.wav', 'assets/selftest/tet.wav',
  'data/tet.json', 'data/eng.json', 'data/examples.json', 'data/freq.json', 'data/phrasebook.json', 'data/casual.json', 'data/tetun-lm.json',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-180.png',
];
const LARGE = ['vendor/transformers.js', 'vendor/ort.wasm.min.mjs', 'vendor/ort-wasm-simd-threaded.mjs', 'vendor/ort-wasm-simd-threaded.wasm',
  'vendor/tesseract/tesseract.min.js', 'vendor/tesseract/worker.min.js', 'vendor/tesseract/tesseract-core-simd-lstm.wasm.js',
  'vendor/tesseract/lang/por.traineddata.gz', 'vendor/tesseract/lang/eng.traineddata.gz'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(VERSION);
    await c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })));
    // speech runtime (~15 MB): cache too, but don't fail install if it can't be fetched
    await Promise.all(LARGE.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // Carry over files cached on first use (e.g. the older-iPhone engine in vendor/compat/) so an
    // app update never removes something that was ready offline.
    const cur = await caches.open(VERSION);
    for (const k of await caches.keys()) {
      if (!k.startsWith('lia-v') || k === VERSION) continue;
      const old = await caches.open(k);
      for (const req of await old.keys()) {
        if (!/\/(vendor|voices)\//.test(new URL(req.url).pathname)) continue;
        if (!(await cur.match(req, { ignoreSearch: true }))) { const r = await old.match(req); if (r) await cur.put(req, r); }
      }
    }
    for (const k of await caches.keys()) if (k.startsWith('lia-') && k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

// Cross-origin isolation lets the speech engine use several CPU threads (about 10x
// faster). Static hosts can't set these headers, so the service worker adds them.
function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res;
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // models etc. handled by the page
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    // pages and code: network first when online (so updates arrive), cache when offline
    const fresh = e.request.mode === 'navigate' || /\.(js|css|html|webmanifest)$/.test(url.pathname);
    if (!fresh) {
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return isolate(hit);
    }
    try {
      const res = await fetch(e.request);
      if (res.ok && fresh) c.put(e.request, res.clone());
      else if (res.ok && /\/(vendor|data|voices)\//.test(url.pathname)) c.put(e.request, res.clone());
      return isolate(res);
    } catch (err) {
      const hit = await c.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' ? await c.match('index.html') : null);
      if (hit) return isolate(hit);
      throw err;
    }
  })());
});

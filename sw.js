// Offline support for the hosted (https) copy of All in One.
// Network first so updates show up right away; the cached copy is used when there is no connection.
// Only the app's own files are cached — records and documents stay in the browser's own storage.
const CACHE = 'all-in-one-20261218152221';
const NETWORK_TIMEOUT_MS = 5000;
const CALENDAR_CACHE = 'all-in-one-calendar';
// The text reader for the medication screenshot scan (about 11 MB). It is kept in its own cache,
// so it downloads once, not again with every app update. Change the name only when these files change.
const OCR_CACHE = 'all-in-one-ocr-5.1.1';
const OCR_FILES = [
  './vendor/tesseract/tesseract.min.js',
  './vendor/tesseract/worker.min.js',
  './vendor/tesseract/tesseract-core-lstm.wasm.js',
  './vendor/tesseract/tesseract-core-simd-lstm.wasm.js',
  './vendor/tesseract/eng.traineddata.gz'
];
const APP_FILES = [
  './',
  './index.html',
  './all-in-one.js',
  './sync.js',
  './manifest.json',
  './icon.png',
  './icon-header.png',
  './vendor/tailwindcss.js',
  './vendor/jspdf/jspdf.umd.min.js',
  './vendor/jspdf/jspdf.plugin.autotable.min.js'
];

// The app's own files, as full paths (the page itself, its scripts, icons and libraries)
const APP_PATHS = new Set(APP_FILES.map((f) => new URL(f, self.location.href).pathname));
function isAppFile(url) { return APP_PATHS.has(new URL(url).pathname); }

self.addEventListener('install', (event) => {
  // Save the text reader for offline use (only downloads once; a failure is tried again next time and
  // never stops the update). It is inside waitUntil so the browser does not stop the download partway.
  const saveReader = caches.open(OCR_CACHE).then((cache) => Promise.all(OCR_FILES.map((f) =>
    cache.match(f).then((hit) => hit || cache.add(f))))).catch(() => {});
  // The app itself must all arrive, or the update waits for next time. The extra libraries are saved one by
  // one, so a single file that fails to download doesn't block every future update (it is fetched when needed).
  const CORE = APP_FILES.filter((f) => !f.includes('/vendor/') || f.includes('tailwindcss'));
  const EXTRA = APP_FILES.filter((f) => !CORE.includes(f));
  event.waitUntil(Promise.all([
    // 'reload' skips the browser's own short-term copy, so a new version never saves old files
    caches.open(CACHE).then((cache) => cache.addAll(CORE.map((f) => new Request(f, { cache: 'reload' })))
      .then(() => Promise.all(EXTRA.map((f) => cache.add(new Request(f, { cache: 'reload' })).catch(() => {}))))),
    saveReader
  ]).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      // Only this app's old caches: other projects on the same github.io address keep theirs
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('all-in-one') && k !== CACHE && k !== CALENDAR_CACHE && k !== OCR_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // "Add to Calendar" on iPhone: the app stores the event here, and Safari opens it as a calendar card
  if (new URL(req.url).pathname.includes('/calendar/')) {
    event.respondWith(caches.open(CALENDAR_CACHE)
      .then((cache) => cache.match(req, { ignoreSearch: true }))
      .then((hit) => hit || new Response('This calendar event is no longer available. Go back and tap Add to Calendar again.', { status: 404 })));
    return;
  }
  // Text reader files never change for a given version: use the saved copy first
  if (new URL(req.url).pathname.includes('/vendor/tesseract/')) {
    event.respondWith(caches.open(OCR_CACHE).then((cache) => cache.match(req, { ignoreSearch: true }).then((hit) => hit ||
      fetch(req).then((res) => { if (res.status === 200) cache.put(req, res.clone()).catch(() => {}); return res; }))));
    return;
  }
  // The exact file first: "sync.js?v=..." is saved once per version, and a loose match would hand back the oldest one
  const fromCache = () => caches.match(req)
    .then((hit) => hit || caches.match(req, { ignoreSearch: true }))
    .then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : undefined));
  // Always ask the server whether a file changed (GitHub Pages otherwise lets browsers reuse a copy
  // for 10 minutes), so a new version shows up the next time the app opens
  const fetchNetwork = () => fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
    .then((res) => {
      // Only complete answers can be saved (a partial 206 answer can't), and only the app's own files:
      // nothing else served from this address is ever kept
      if (res.status === 200 && isAppFile(req.url)) {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy)
          // Drop saved copies of the same file from earlier versions (same path, different "?v=")
          .then(() => cache.keys(req, { ignoreSearch: true }))
          .then((olds) => Promise.all(olds.filter((o) => o.url !== req.url).map((o) => cache.delete(o))))).catch(() => {});
      }
      // A server error page: the saved copy is better, when there is one
      if (!res.ok) return fromCache().then((hit) => hit || res);
      return res;
    });
  // A versioned script ("sync.js?v=...") never changes for that version: the saved copy goes first, so a page
  // opened from the saved copy on a weak signal always gets its own matching scripts, never newer ones
  if (new URL(req.url).searchParams.has('v') && isAppFile(req.url)) {
    event.respondWith(caches.match(req).then((hit) => hit || fetchNetwork().catch(() => fromCache().then((h) => h || Response.error()))));
    return;
  }
  const network = fetchNetwork();
  const networkOrCache = network.catch(() => fromCache().then((hit) => hit || Response.error()));
  let response = networkOrCache;
  if (req.mode === 'navigate') {
    // On a very weak signal, open the saved copy after a few seconds instead of waiting for the network
    // (with no saved copy, keep waiting for the network)
    const slow = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT_MS)).then(fromCache).then((hit) => hit || networkOrCache);
    response = Promise.race([networkOrCache, slow]);
  }
  event.respondWith(response);
});

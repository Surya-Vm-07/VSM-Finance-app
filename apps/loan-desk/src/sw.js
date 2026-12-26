/*
 * Offline support. The whole app is a handful of static files, so they are all
 * cached on install and served cache-first: the app opens with no signal.
 * A new build has a new CACHE name (set by build.mjs from the content hash), so
 * the next visit installs it and drops the old cache. Loan data is never here:
 * it lives in the page's localStorage / IndexedDB.
 */
const CACHE = 'loandesk-__VERSION__';
const FILES = __FILES__;

self.addEventListener('install', (e) => {
  // 'reload' skips the browser's own cache: GitHub Pages lets it keep files for 10 minutes, and without this a new
  // version could store the old page under its name.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('loandesk-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (c) => {
      // Navigations (opening the app) always get the cached page, whatever the path or query.
      const hit = await c.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true });
      return hit || fetch(req);
    }),
  );
});

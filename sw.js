/* ArpitTypes service worker — makes the app installable and fully offline.
 *
 * Cache strategy note: JS is deliberately NOT precached into the shell cache.
 * If it were, a returning visitor would keep getting that exact copy forever,
 * because cache lookups return the oldest match. Instead:
 *   - the shell holds index.html, the manifest and the icons
 *   - JS/other same-origin assets are cached on first use and refreshed in the
 *     background (stale-while-revalidate), so deploys land on the next visit
 *
 * Bump VERSION whenever the shell assets change.
 */
const VERSION = 'v2.0.1';
const SHELL_CACHE = `arpittypes-shell-${VERSION}`;
const RUNTIME_CACHE = `arpittypes-runtime-${VERSION}`;

const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/assets/icon-192.png', '/assets/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // addAll is atomic in the wrong way: one 404 would kill the whole install.
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never intercept cross-origin requests (the Google font, for example).
  if (url.origin !== self.location.origin) return;

  // Navigations: network first so a new deploy is picked up immediately,
  // falling back to the cached shell when offline.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() =>
          caches.match('/index.html').then((hit) => hit ?? caches.match('/') ?? Response.error()),
        ),
    );
    return;
  }

  // Static assets: serve from cache, refresh in the background.
  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) {
        fetch(request)
          .then((response) => {
            if (response.ok) {
              caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, response));
            }
          })
          .catch(() => {});
        return hit;
      }
      return fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => Response.error());
    }),
  );
});

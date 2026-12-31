/* AruTypes service worker — makes the app installable and fully offline.
 *
 * Strategy, and why it is shaped like this:
 *
 *   HTML + JS  -> network first, cache only as the offline fallback.
 *   everything else (icons, fonts, manifest) -> cache first, refresh behind.
 *
 * An earlier version served JS stale-while-revalidate and HTML network-first.
 * That is a recipe for a mismatched app: the first load after a deploy got the
 * NEW index.html together with the OLD app.js from cache, so the page had
 * buttons the script knew nothing about and ids the script expected but the
 * markup no longer had. The UI then half-wired and looked broken.
 *
 * The whole app is a few dozen kilobytes, so always taking the network when it
 * is available costs nothing and can never mix versions.
 *
 * Bump VERSION whenever the shell assets change.
 */
const VERSION = 'v2.4.0';
const SHELL_CACHE = `arpittypes-shell-${VERSION}`;
const RUNTIME_CACHE = `arpittypes-runtime-${VERSION}`;

const SHELL = ['/', '/index.html', '/manifest.webmanifest', '/assets/icon-192.png', '/assets/icon-512.png'];

/** Code that must never be served stale: the app and everything it imports. */
const isCode = (url) =>
  url.pathname === '/' ||
  url.pathname.endsWith('.html') ||
  url.pathname.endsWith('.js');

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

  const offlineFallback = () =>
    caches.match('/index.html').then((hit) => hit ?? caches.match('/') ?? Response.error());

  // Navigations and code: always ask the network first, so a deploy can never
  // pair a new document with an old script.
  if (request.mode === 'navigate' || isCode(url)) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(SHELL_CACHE).then((cache) => {
              // navigations all collapse onto the shell document
              cache.put(request.mode === 'navigate' ? '/index.html' : request, copy);
            });
          }
          return response;
        })
        .catch(() =>
          request.mode === 'navigate'
            ? offlineFallback()
            : caches.match(request).then((hit) => hit ?? Response.error()),
        ),
    );
    return;
  }

  // Static assets (icons, manifest, images): serve from cache, refresh behind.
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

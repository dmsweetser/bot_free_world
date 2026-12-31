'use strict';
// Bot-Free World — the service worker.
//
// Its whole job is small: keep a copy of the app shell (the one
// HTML page) so an installed Vale can open even with no network,
// and hand it back only when the network cannot answer. It is
// NETWORK-FIRST: every opening asks the living server first, so a
// redeployed shell is picked up at once and never served stale.
//
// It caches the shell ONLY. Nothing else is ever stored — no API
// answers, no auth ceremonies, no entry tickets, nothing about the
// socket. A cached shell is not a way in: entry still demands the
// passkey ceremony against the live server, every single time, and
// the presence pulse still runs over the live socket. The bot
// barrier lives in the authenticator and the server's checks, and
// this file touches neither.
//
// SW_VERSION is the shell's mark: bump it whenever the served shell
// changes. On activate, every older cache is evicted.
const SW_VERSION = 'bfw-shell-v1';
const SHELL_URL = '/';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SW_VERSION)
      .then((cache) => cache.add(SHELL_URL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // The shell is the page itself, by either of its names. Everything
  // else on this origin — manifest, icons, the privacy and sponsor
  // pages, and above all the /auth/* ceremonies — goes straight to
  // the network and is never cached.
  if (url.pathname !== '/' && url.pathname !== '/index.html') return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(SW_VERSION).then((cache) => cache.put(SHELL_URL, copy));
        }
        return res;
      })
      .catch(() => caches.match(SHELL_URL))
  );
});

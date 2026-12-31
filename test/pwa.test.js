'use strict';
// The installable shell (Dec 31, 2026): a web app manifest, icons
// drawn from the world's own tree, and a service worker that keeps
// a copy of the shell for offline opening — network-first, and the
// shell ONLY. The bot barrier is untouched by all of it: nothing
// here can mint a ticket or answer a pulse, and these tests pin
// that shape so it cannot quietly grow.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestServer } = require('./helper');

const pub = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

test('pwa: the manifest is served with the right shape', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const res = await fetch(base + '/manifest.webmanifest');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/manifest\+json/);
  const m = await res.json();
  assert.equal(m.name, 'Bot-Free World');
  assert.ok(m.short_name, 'a short name');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.equal(m.theme_color, '#17251a');
  assert.equal(m.background_color, '#17251a');
  const sizes = m.icons.map((i) => i.sizes + (i.purpose ? ':' + i.purpose : ''));
  assert.ok(sizes.includes('192x192'), 'a 192 icon');
  assert.ok(sizes.includes('512x512'), 'a 512 icon');
  assert.ok(sizes.includes('512x512:maskable'), 'a maskable 512 icon');
});

test('pwa: the icons are real PNGs of their named sizes, served as images', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable-512.png', 512]]) {
    const onDisk = fs.readFileSync(path.join(__dirname, '..', 'public', 'icons', file));
    assert.deepEqual([...onDisk.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], file + ' carries the PNG magic');
    assert.equal(onDisk.readUInt32BE(16), size, file + ' width');
    assert.equal(onDisk.readUInt32BE(20), size, file + ' height');
    const res = await fetch(base + '/icons/' + file);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /image\/png/);
  }
});

test('pwa: the client carries the manifest link, the theme color, and the registration', () => {
  const html = pub('index.html');
  assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest">'), 'manifest link');
  assert.ok(html.includes('<meta name="theme-color" content="#17251a">'), 'theme color');
  assert.ok(html.includes("navigator.serviceWorker.register('/sw.js')"), 'the worker is registered');
});

test('pwa: the service worker is network-first for the shell and caches nothing else', () => {
  const sw = pub('sw.js');
  assert.match(sw, /SW_VERSION = 'bfw-shell-v\d+'/, 'a version marker marks the shell');
  assert.ok(sw.includes("addEventListener('activate'"), 'old caches are evicted on activate');
  assert.ok(sw.includes('caches.delete'), 'eviction actually deletes');
  // Network-first: in the fetch handler the network is asked before
  // any cache is consulted.
  const handler = sw.slice(sw.indexOf("addEventListener('fetch'"));
  assert.ok(handler.indexOf('fetch(event.request)') >= 0, 'the handler fetches');
  assert.ok(handler.indexOf('fetch(event.request)') < handler.indexOf('caches.match'), 'the fetch comes before the cache fallback');
  // Only the shell is ever written to a cache — every add/put names it.
  for (const m of sw.matchAll(/cache\.(?:add|put)\(([^)]*)\)/g)) {
    assert.ok(m[1].includes('SHELL'), 'a cache write names the shell only: ' + m[0]);
  }
  const matches = [...sw.matchAll(/caches\.match\(([^)]*)\)/g)];
  assert.ok(matches.length >= 1 && matches.every((m) => m[1].includes('SHELL')), 'the only cache read is the shell');
  // The gate: nothing but the page's own two names is handled at all.
  assert.ok(sw.includes("url.pathname !== '/' && url.pathname !== '/index.html'"), 'non-shell requests are left to the network');
});

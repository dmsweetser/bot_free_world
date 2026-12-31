'use strict';
// The transparency round (Dec 31, 2026): /privacy serves the full policy,
// and the landing page carries both public links — Privacy and Source.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helper');

test('privacy page serves 200 with the policy', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const res = await fetch(base + '/privacy');
  assert.equal(res.status, 200);
  const txt = await res.text();
  assert.match(txt, /exactly what we keep/);
  assert.match(txt, /credentials/);
  assert.match(txt, /GoatCounter/);
  assert.match(txt, /Never collected/);
});

test('landing page links to /privacy and to the public source repo', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const txt = await res.text();
  assert.ok(txt.includes('href="/privacy"'), 'landing links to /privacy');
  assert.ok(txt.includes('Privacy — exactly what we keep'), 'privacy link text present');
  assert.ok(txt.includes('https://github.com/dmsweetser/bot_free_world'), 'landing links to the source repo');
  assert.ok(txt.includes('Built by AI. Unplayable by AI.'), 'disclaimer still prominent');
});

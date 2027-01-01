'use strict';
// Item 46 (Daniel, Jan 1, 2027): graceful updates. When a deploy
// begins, the running server holds the world: play freezes, every
// hero is told the Vale is being renewed, pulse deadlines and
// resume bridges stretch so nobody is punished for the pause, and
// the trigger door answers only to the environment's credential —
// to everyone else it does not exist. Local instances only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeCredential, registerPlayer, tryConnect, waitFor, startTestServer } = require('./helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'test-token-46';

async function boot(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-upd-'));
  return startTestServer({ dbPath: path.join(dir, 't.db'), pulseIntervalMs: 3600000, ...opts });
}

test('the update door answers only to its credential', async (t) => {
  const { handle, base } = await boot({ updateToken: TOKEN });
  t.after(() => handle.close());
  const call = (tok) => fetch(base + '/internal/update', {
    method: 'POST', headers: tok ? { 'x-update-token': tok } : {},
  });
  assert.equal((await call(null)).status, 404, 'no credential: the door does not exist');
  assert.equal((await call('wrong-token')).status, 404, 'wrong credential: the door does not exist');
  const okRes = await call(TOKEN);
  assert.equal(okRes.status, 200, 'the right credential opens it');
  assert.equal((await okRes.json()).ok, true);
});

test('without a configured credential, the door never exists', async (t) => {
  const { handle, base } = await boot();
  t.after(() => handle.close());
  const res = await fetch(base + '/internal/update', { method: 'POST', headers: { 'x-update-token': 'anything' } });
  assert.equal(res.status, 404);
});

test('the freeze: heroes are told, the world holds still, pulses stretch', async (t) => {
  const { handle, base, wsBase } = await boot({ updateToken: TOKEN });
  t.after(() => handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(base, cred, 'Warden Mae', 'warden');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].length === 1);
  const p = [...handle.internals.players.values()][0];
  // Control: before the word, a step is a step.
  const x0 = p.x;
  conn.ws.send(JSON.stringify({ t: 'mv', x: 1, y: 0 }));
  await sleep(450);
  assert.ok(p.x > x0, 'control: the hero walks before the freeze');
  conn.ws.send(JSON.stringify({ t: 'mv', x: 0, y: 0 }));
  await sleep(200);
  const frozenX = p.x, frozenY = p.y;
  const pulseAt0 = p.nextPulseAt;
  const res = await fetch(base + '/internal/update', { method: 'POST', headers: { 'x-update-token': TOKEN } });
  assert.equal(res.status, 200);
  await waitFor(() => conn.msgs.some((m) => m.t === 'update'));
  assert.ok(p.nextPulseAt - pulseAt0 >= 290000, 'the next pulse stretched by the grace (nobody is punished for the pause)');
  // During the freeze: steps and deeds are simply not heard.
  conn.ws.send(JSON.stringify({ t: 'mv', x: 1, y: 0 }));
  conn.ws.send(JSON.stringify({ t: 'act' }));
  await sleep(500);
  assert.equal(p.x, frozenX, 'no step is taken while the world is held');
  assert.equal(p.y, frozenY, 'no drift while the world is held');
  conn.ws.close();
});

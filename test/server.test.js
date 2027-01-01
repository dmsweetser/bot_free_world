'use strict';
// End-to-end tests against a real server instance: HTTP ceremonies,
// ticket-gated sockets, movement, acorn gathering, combat, the
// fellowship gate, and the presence pulse.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, buildAssertion, post, registerPlayer, enterPlayer,
  tryConnect, waitFor, startTestServer,
} = require('./helper');
const { b64uDecode, b64uEncode } = require('../lib/b64u');
const { STONES, GATE_TILE } = require('../server');

test('GET / serves the client within budget; world layout is as designed', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length <= 262144, `client served at ${buf.length} bytes`);
  const { tileAt } = handle.internals;
  assert.equal(tileAt(GATE_TILE.x, GATE_TILE.y), 'G');
  for (const s of STONES) assert.equal(tileAt(s.x, s.y), 'S');
  // The rebuilt Vale: a river town — its river runs down the
  // canvas and bridges where the street crosses it (which bank the
  // river takes is the founding coin-flip's business).
  const town = handle.internals.world.towns[0];
  let bridgeX = -1;
  for (let x = town.ox; x < town.ox + town.w; x++) if (tileAt(x, town.cy) === '=') { bridgeX = x; break; }
  assert.ok(bridgeX >= 0, 'the street bridges the river');
  assert.equal(tileAt(bridgeX, town.oy + 4), '~'); // the river itself, north of the street
  assert.ok(['.', 'd'].includes(tileAt(town.cx, town.cy))); // village green
});

test('a socket without a ticket is refused', async (t) => {
  const { handle, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const noTicket = await tryConnect(wsBase, null);
  assert.equal(noTicket.opened, false);
  const badTicket = await tryConnect(wsBase, 'not-a-real-ticket');
  assert.equal(badTicket.opened, false);
  assert.equal(handle.internals.players.size, 0);
});

test('registration requires a valid class and persists it', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const bad = await post(base, '/auth/register/start', { name: 'Ada', cls: 'paladin' });
  assert.equal(bad.status, 400);
  const cred = makeCredential();
  const { credId } = await registerPlayer(base, cred, 'Ada', 'warden');
  const stored = handle.store.getCredential(credId);
  assert.ok(stored);
  const player = handle.store.getPlayer(stored.player_id);
  assert.equal(player.class, 'warden');
  assert.equal(player.level, 1);
  assert.equal(player.kit, null, 'kits are retired — the class alone is the hero’s type');
  assert.equal(player.weapon_item, null, 'gear is granted as items on first entry, not at registration');
});

test('entry tickets are single-use and expire', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ ticketTtlMs: 400 });
  t.after(() => handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(base, cred);
  const first = await tryConnect(wsBase, ticket);
  assert.equal(first.opened, true);
  // The same ticket cannot open a second socket.
  const reuse = await tryConnect(wsBase, ticket);
  assert.equal(reuse.opened, false);
  first.ws.close();
  // A fresh ticket left unused past its TTL is refused too.
  const ticket2 = await enterPlayer(base, cred);
  await new Promise((r) => setTimeout(r, 500));
  const expired = await tryConnect(wsBase, ticket2);
  assert.equal(expired.opened, false);
});

test('enter ceremony works, and a UV-less assertion is refused', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const cred = makeCredential();
  await registerPlayer(base, cred);
  // UV-less assertion: the whole point of the world — refused.
  const start = await post(base, '/auth/enter/start', { credId: b64uEncode(cred.credId) });
  assert.equal(start.status, 200);
  const challenge = b64uDecode(start.json.publicKey.challenge);
  const noUv = buildAssertion(cred, { challenge, uv: false });
  const refused = await post(base, '/auth/enter/finish', {
    session: start.json.session,
    response: {
      id: b64uEncode(cred.credId),
      authenticatorData: b64uEncode(noUv.authenticatorData),
      clientDataJSON: b64uEncode(noUv.clientDataJSON),
      signature: b64uEncode(noUv.signature),
    },
  });
  assert.equal(refused.status, 401);
  // Proper UV assertion: ticket, socket, welcome, state.
  const ticket = await enterPlayer(base, cred);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => conn.msgs.some((m) => m.t === 'w' && m.map.length === handle.internals.world.w * handle.internals.world.h));
  await waitFor(() => conn.msgs.some((m) => m.t === 's' && m.ps.length === 1));
  conn.ws.close();
});

test('movement: a held input vector glides the player smoothly, seen in state', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(base, cred, 'Walker', 'wayfarer');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => conn.msgs.some((m) => m.t === 's'));
  const p = [...handle.internals.players.values()][0];
  const startX = p.x;
  conn.ws.send(JSON.stringify({ t: 'mv', x: 1, y: 0 }));
  await waitFor(() => p.x > startX, 3000);
  assert.ok(p.x > startX, 'player moved east');
  conn.ws.send(JSON.stringify({ t: 'mv', x: 0, y: 0 }));
  conn.ws.close();
});

test('combat: striking a goblin grants a little standing, persisted', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(base, cred, 'Fighter', 'wayfarer');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => handle.internals.players.size === 1);
  const p = [...handle.internals.players.values()][0];
  const goblin = handle.internals.monsters.find((m) => m.kind === 0);
  goblin.x = p.x + 1;
  goblin.y = p.y;
  goblin.hp = 3;
  goblin.moveCdUntil = Date.now() + 100_000; // hold still for the test
  goblin.biteCdUntil = Date.now() + 100_000;
  p.face = { x: 1, y: 0 };
  conn.ws.send(JSON.stringify({ t: 'hit' }));
  await waitFor(() => handle.store.getPlayer(p.id).xp >= 5);
  assert.ok(goblin.hp <= 0, 'goblin died');
  const row = handle.store.getPlayer(p.id);
  // The standing a beast grants is its kind's, weighed by the band
  // it lived in (item 9): deep-country kills are worth more.
  const want = Math.max(1, Math.round(5 * (goblin.xpMul || 1)));
  assert.equal(row.xp, want);
  assert.equal(row.renown, want);
  assert.equal(row.level, 1);
  conn.ws.close();
});

test('fellowship gate: one player is not enough, two open the way', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ gateHoldMs: 200, gateOpenMs: 3000 });
  t.after(() => handle.close());
  const credA = makeCredential();
  const credB = makeCredential();
  const a = await registerPlayer(base, credA, 'One', 'wayfarer');
  const b = await registerPlayer(base, credB, 'Two', 'warden');
  const connA = await tryConnect(wsBase, a.ticket);
  const connB = await tryConnect(wsBase, b.ticket);
  assert.equal(connA.opened, true);
  assert.equal(connB.opened, true);
  await waitFor(() => handle.internals.players.size === 2);
  const [pa, pb] = [...handle.internals.players.values()];
  const { gate, passable } = handle.internals;
  // One player on one stone: the way stays shut.
  pa.x = STONES[0].x; pa.y = STONES[0].y;
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(gate.openUntil <= Date.now(), 'gate stayed shut for a lone player');
  assert.equal(passable(GATE_TILE.x, GATE_TILE.y, false, Date.now()), false);
  // Two players, two stones, a few seconds of overlap: it opens.
  pb.x = STONES[1].x; pb.y = STONES[1].y;
  await waitFor(() => gate.openUntil > Date.now());
  assert.equal(passable(GATE_TILE.x, GATE_TILE.y, false, Date.now()), true);
  // …but never for monsters.
  assert.equal(passable(GATE_TILE.x, GATE_TILE.y, true, Date.now()), false);
  connA.ws.close();
  connB.ws.close();
});

test('the wilds are well stocked, and the town stays safe', async (t) => {
  const { handle } = await startTestServer();
  t.after(() => handle.close());
  const ms = handle.internals.monsters;
  assert.ok(ms.length >= 36, `expected several times the old dozen monsters, got ${ms.length}`);
  const town = handle.internals.world.towns[0];
  for (const m of ms) {
    const dGreen = Math.max(Math.abs(m.home.x - town.cx), Math.abs(m.home.y - town.cy));
    assert.ok(dGreen > 6, `${m.kind} spawned within reach of the green`);
    assert.equal(handle.internals.plotIdAt(m.home.x, m.home.y), -1, 'no monster spawns on a homestead');
  }
});

test('area of interest: distant folk are not sent; the shared world still flows', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const credA = makeCredential();
  const credB = makeCredential();
  const a = await registerPlayer(base, credA, 'Far', 'wayfarer');
  const b = await registerPlayer(base, credB, 'Near', 'warden');
  const connA = await tryConnect(wsBase, a.ticket);
  const connB = await tryConnect(wsBase, b.ticket);
  assert.equal(connA.opened, true);
  assert.equal(connB.opened, true);
  await waitFor(() => handle.internals.players.size === 2);
  const [pa, pb] = [...handle.internals.players.values()];
  // Hold the whole menagerie still so nobody wanders into the shot.
  for (const m of handle.internals.monsters) {
    m.moveCdUntil = Date.now() + 100_000;
    m.biteCdUntil = Date.now() + 100_000;
  }
  const latest = (conn) => [...conn.msgs].reverse().find((m) => m.t === 's');
  // Opposite corners of the Vale: each sees only themselves.
  Object.assign(pa, { x: 6.5, y: 6.5 });
  Object.assign(pb, { x: 58.5, y: 58.5 });
  await waitFor(() => {
    const s = latest(connA);
    return s && s.ps.length === 1 && s.ps[0][0] === pa.id;
  });
  const far = latest(connA);
  assert.ok(Array.isArray(far.lb) && Array.isArray(far.hs) && typeof far.me.tn === 'string', 'standings, homesteads, and your place in the world still arrive whole');
  // A monster held far away is likewise absent; brought near, it appears.
  const mon = handle.internals.monsters[0];
  Object.assign(mon, { x: 58.5, y: 6.5, deadUntil: 0, hp: mon.maxHp });
  await waitFor(() => {
    const s = latest(connA);
    return s && !s.ms.some((e) => e[0] === 0);
  });
  Object.assign(mon, { x: pa.x + 3, y: pa.y });
  await waitFor(() => {
    const s = latest(connA);
    return s && s.ms.some((e) => e[0] === 0);
  });
  // And when Near walks up, Far sees them.
  Object.assign(pb, { x: pa.x + 2, y: pa.y });
  await waitFor(() => {
    const s = latest(connA);
    return s && s.ps.some((e) => e[0] === pb.id);
  });
  connA.ws.close();
  connB.ws.close();
});

test('pulse: a player who does not answer is removed', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ pulseIntervalMs: 150, pulseTimeoutMs: 250 });
  t.after(() => handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(base, cred);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  const closed = new Promise((r) => conn.ws.once('close', r));
  await Promise.race([
    closed,
    new Promise((_, rej) => setTimeout(() => rej(new Error('socket stayed open')), 4000)),
  ]);
  await waitFor(() => handle.internals.players.size === 0);
});

test('pulse: a player who answers with fresh UV assertions stays', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ pulseIntervalMs: 150, pulseTimeoutMs: 400 });
  t.after(() => handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(base, cred);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  conn.ws.on('message', (d) => {
    let m;
    try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.t !== 'pulse') return;
    const a = buildAssertion(cred, { challenge: b64uDecode(m.challenge) });
    conn.ws.send(JSON.stringify({
      t: 'pulse', pid: m.pid,
      auth: b64uEncode(a.authenticatorData),
      cdj: b64uEncode(a.clientDataJSON),
      sig: b64uEncode(a.signature),
    }));
  });
  await new Promise((r) => setTimeout(r, 1600)); // several pulse cycles
  assert.equal(conn.ws.readyState, 1, 'socket still open');
  assert.equal(handle.internals.players.size, 1, 'player still in the world');
  conn.ws.close();
});

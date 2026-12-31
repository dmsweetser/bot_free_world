'use strict';
// The Darkness: per-tile light in the wilds, honestly enforced fog,
// remembered country, and the Stone of the Promise — which is words
// only, and this suite keeps it that way. All against local
// throwaway servers; the live world is never touched.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  makeCredential, registerPlayer, enterPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { Store } = require('../lib/store');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);
const states = (conn) => conn.msgs.filter((m) => m.t === 's');
const lastState = (conn) => [...conn.msgs].reverse().find((m) => m.t === 's');

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true, name + ' connects');
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

// Hold every monster still and harmless: the darkness tests stage
// their own weather and do not want the wilds improvising.
function freezeAll(handle, except = null) {
  const until = Date.now() + 600_000;
  for (const m of handle.internals.monsters) {
    if (m === except) continue;
    m.moveCdUntil = until; m.biteCdUntil = until;
  }
}
function stageMonster(handle, m, x, y) {
  m.x = x; m.y = y; m.deadUntil = 0;
  if (m.hp <= 0) m.hp = m.maxHp;
  m.moveCdUntil = Date.now() + 600_000; m.biteCdUntil = Date.now() + 600_000;
  return m;
}
// Park every monster but the staged ones along the north edge,
// frozen: a monster erodes the light around wherever it happens to
// stand, and a test's control ground must have no uninvited guests.
function parkMonsters(handle, except = []) {
  let i = 0;
  for (const m of handle.internals.monsters) {
    if (except.includes(m)) continue;
    m.x = 3.5 + (i % 8); m.y = 3.5; i++;
    m.moveCdUntil = Date.now() + 600_000; m.biteCdUntil = Date.now() + 600_000;
  }
}
const strike = (conn, p) => { p.atkCdUntil = 0; conn.ws.send(JSON.stringify({ t: 'hit' })); };
// No automatic dark ticks in these tests: the darkness moves when a
// test moves it, by hand, through internals.
const DARK_OFF = { darkTickMs: 600_000 };

test('town light is permanent, and the wilds begin dark', async (t) => {
  const { handle } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  const D = handle.internals.dark;
  assert.equal(D.isLitAt(28, 30), true, 'the green is lit');
  assert.equal(D.isLitAt(30, 27), true, 'the board stands in light');
  assert.equal(D.isLitAt(26, 28), true, 'the chest stands in light');
  assert.equal(D.isLitAt(34, 25), true, 'the barn stands in light');
  assert.equal(D.isLitAt(16, 15), true, 'a homestead plot is lit (plot at 14,14)');
  assert.equal(D.isLitAt(57, 27), true, 'even the far east plot is lit (plot at 56,26)');
  assert.equal(D.isLitAt(48, 14), true, 'the Stone of the Promise is a lamp');
  assert.equal(D.isLitAt(46, 14), true, 'the ground beside the Stone is lit');
  assert.equal(D.isLitAt(5, 55), false, 'Wolfwood starts dark');
  assert.equal(D.isLitAt(44, 5), false, 'the Goblin Warrens start dark');
  assert.equal(D.isLitAt(20, 50), false, 'the Hollow Webs start dark');
  // A monster standing on the green cannot darken it, ever.
  freezeAll(handle);
  const gob = stageMonster(handle, handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha), 28.5, 30.5);
  assert.ok(gob);
  const t0 = Date.now();
  for (let i = 0; i < 30; i++) D.tickDark(t0);
  assert.equal(D.isLitAt(28, 30, t0), true, 'the green cannot fall dark');
});

test('a hero carries a ring of light — and no hero’s light is stronger for age', async (t) => {
  const { handle, base, wsBase } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  freezeAll(handle);
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Lamplighter', 'wayfarer');
  const D = handle.internals.dark;
  p.x = 10.5; p.y = 50.5; // deep in Wolfwood
  assert.equal(D.isLitAt(10, 50), true, 'the ground at a hero’s feet is lit');
  assert.equal(D.isLitAt(14, 50), true, 'four tiles out is lit');
  assert.equal(D.isLitAt(17, 50), false, 'seven tiles out is dark');
  assert.equal(D.isLitAt(10, 58), false, 'the ring ends well before eight tiles');
  // The one sparing widening: the Star-Sight boon's ring, a tool —
  // not a rank. (It was the Star-reader kit's tool before the
  // redesign folded the kits into their classes.)
  p.boons = ['star-sight'];
  p.fx = handle.internals.fxOf(p);
  assert.equal(D.isLitAt(16, 50), true, 'a Star-Sight bearer sees a little farther (5.5 tiles out)');
  p.boons = [];
  p.fx = handle.internals.fxOf(p);
  assert.equal(D.isLitAt(16, 50), false, 'and without the boon, not');
  conn.ws.close();
});

test('presence stamps the ground a hero walks, and the stamp fades', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ ...DARK_OFF, presenceLightMs: 60_000 });
  t.after(() => handle.close());
  freezeAll(handle);
  parkMonsters(handle); // a wolf standing on the spot would drink the fresh stamp in the same tick
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Pilgrim', 'gardener');
  const D = handle.internals.dark;
  p.x = 10.5; p.y = 50.5;
  const t0 = Date.now();
  D.tickDark(t0);
  p.x = 28.5; p.y = 30.5; // walk away, back to the green
  assert.equal(D.isLitAt(10, 50, t0 + 1_000), true, 'the ground stays lit behind the walker');
  assert.equal(D.isLitAt(10, 50, t0 + 61_000), false, 'and in time it fades back to dark');
  assert.equal(D.seenHas(p.id, 10, 50), true, 'but the hero remembers having stood there');
  conn.ws.close();
});

test('a kill stamps the ground with light for hours', async (t) => {
  const { handle, base, wsBase } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Warden of Roads', 'warden');
  const D = handle.internals.dark;
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  freezeAll(handle, gob);
  p.x = 20.5; p.y = 20.5;
  stageMonster(handle, gob, 21.5, 20.5);
  gob.hp = 1;
  p.face = { x: 1, y: 0 };
  const t0 = Date.now();
  strike(conn, p);
  await waitFor(() => gob.deadUntil > Date.now());
  const exp = D.litUntil.get('21,20');
  assert.ok(exp && exp > t0 + 2.9 * 3600_000, 'the kill tile holds hours of light');
  assert.ok(D.litUntil.get('24,20') > t0, 'the light spreads around the fall');
  assert.equal(D.litUntil.get('29,20'), undefined, 'and no farther than its radius');
  conn.ws.close();
});

test('monsters pull the dark back over lit country', async (t) => {
  const { handle } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  freezeAll(handle);
  const D = handle.internals.dark;
  const t0 = Date.now();
  D.stamp(20, 20, 0, 3_600_000, t0);
  D.stamp(30, 50, 6, 3_600_000, t0); // a wide lit field, no monster in it
  const gob = stageMonster(handle, handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha), 20.5, 20.5);
  assert.ok(gob);
  parkMonsters(handle, [gob]);
  for (let i = 0; i < 40; i++) D.tickDark(t0);
  assert.equal(D.isLitAt(20, 20, t0), false, 'the haunted tile is dark again');
  assert.equal(D.isLitAt(30, 50, t0), true, 'cleared country with no enemies stays lit');
});

test('lair country re-darkens fastest — the wells drink light', async (t) => {
  const { handle } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  freezeAll(handle);
  parkMonsters(handle);
  const D = handle.internals.dark;
  const t0 = Date.now();
  D.stamp(40, 7, 0, 3_600_000, t0); // inside the Goblin Warrens
  D.stamp(30, 20, 0, 3_600_000, t0); // open country, no zone
  for (let i = 0; i < 10; i++) D.tickDark(t0);
  const zoneExp = D.litUntil.get('40,7');
  const wildExp = D.litUntil.get('30,20');
  assert.ok(zoneExp && wildExp, 'both stamps still stand');
  assert.ok(zoneExp < wildExp, `the lair's tile fades faster (${zoneExp} < ${wildExp})`);
});

test('a fallen alpha buys its country peace', async (t) => {
  const { handle, base, wsBase } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  freezeAll(handle);
  const D = handle.internals.dark;
  const t0 = Date.now();
  // Suppression: with peace recorded, neither teeth nor well drink.
  D.alphaPeace['Goblin Warrens'] = t0;
  D.stamp(40, 7, 0, 3_600_000, t0);
  stageMonster(handle, handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha), 40.5, 7.5);
  D.stamp(6, 52, 0, 3_600_000, t0); // Wolfwood, at war
  stageMonster(handle, handle.internals.monsters.find((m) => m.kind === 1 && !m.alpha), 6.5, 52.5);
  for (let i = 0; i < 20; i++) D.tickDark(t0);
  assert.equal(D.litUntil.get('40,7'), t0 + 3_600_000, 'the peaceful zone keeps every minute of its light');
  assert.equal(D.litUntil.get('6,52'), undefined, 'the warring zone is drunk dry');
  // And a real kill records the peace, with the wider alpha stamp.
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Grubjaw’s Bane', 'warden');
  const alpha = handle.internals.monsters.find((m) => m.alpha === 'Old Grubjaw');
  freezeAll(handle, alpha);
  p.x = 20.5; p.y = 20.5;
  stageMonster(handle, alpha, 21.5, 20.5);
  alpha.hp = 1;
  p.face = { x: 1, y: 0 };
  const t1 = Date.now();
  strike(conn, p);
  await waitFor(() => alpha.deadUntil > Date.now());
  assert.ok(D.alphaPeace['Goblin Warrens'] >= t1, 'the fall is recorded');
  assert.ok(D.litUntil.get('26,20') > t1, 'an alpha’s stamp reaches wider than a common kill’s');
  conn.ws.close();
});

test('the server does not whisper what stands in your darkness', async (t) => {
  const { handle, base, wsBase } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  freezeAll(handle);
  const D = handle.internals.dark;
  const A = await joinPlayer(handle, base, wsBase, makeCredential(), 'Watcher', 'wayfarer');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  const gobIdx = handle.internals.monsters.indexOf(gob);
  stageMonster(handle, gob, 20.5, 50.5); // Hollow Webs country: dark, but within sight-range of the green
  const node = handle.internals.forageNodes.find((n) => {
    const d = Math.hypot(n.x + 0.5 - 28.5, n.y + 0.5 - 30.5);
    return d > 8 && d < 23.5 && !D.isLitAt(n.x, n.y);
  });
  assert.ok(node, 'a dark forage node stands within range of the green');
  const seesGoblin = (s) => s.ms.some((e) => e[0] === gobIdx);
  const seesNode = (s) => s.fg.some((e) => e[0] === node.x && e[1] === node.y);
  let mark = A.conn.msgs.length;
  await sleep(350);
  let fresh = states(A.conn).slice(-3);
  assert.ok(fresh.length && fresh.every((s) => !seesGoblin(s)), 'the goblin in darkness is not sent');
  assert.ok(fresh.every((s) => !seesNode(s)), 'the dark forage node is not sent');
  // Another hero's light reveals it: B stands beside the beast.
  const B = await joinPlayer(handle, base, wsBase, makeCredential(), 'Lamplighter B', 'warden');
  B.p.x = 20.5; B.p.y = 51.5;
  await waitFor(() => states(A.conn).some((s) => seesGoblin(s)
    && s.ps.some((e) => e[0] === B.p.id)), 4000);
  // B leaves; the dark closes again.
  B.conn.ws.close();
  await waitFor(() => ![...handle.internals.players.values()].some((p) => p.id === B.p.id));
  await sleep(350);
  fresh = states(A.conn).slice(-3);
  assert.ok(fresh.every((s) => !seesGoblin(s)), 'gone again when the light goes');
  // Stamped light reveals both beast and forage.
  const now = Date.now();
  D.stamp(20, 50, 1, 600_000, now);
  D.stamp(node.x, node.y, 0, 600_000, now);
  await waitFor(() => { const s = lastState(A.conn); return s && seesGoblin(s) && seesNode(s); }, 4000);
  A.conn.ws.close();
});

test('seen memory round-trips through the store and across visits', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-dark-'));
  const dbPath = path.join(dir, 'world.db');
  const first = await startTestServer({ ...DARK_OFF, dbPath });
  const cred = makeCredential();
  const { conn, p } = await joinPlayer(first.handle, first.base, first.wsBase, cred, 'Rememberer', 'wayfarer');
  freezeAll(first.handle);
  p.x = 10.5; p.y = 50.5;
  first.handle.internals.dark.tickDark(Date.now());
  assert.equal(first.handle.internals.dark.seenHas(p.id, 10, 50), true);
  assert.equal(first.handle.internals.dark.seenHas(p.id, 40, 7), false);
  const pid = p.id;
  conn.ws.close();
  await first.handle.close();
  // On disk: town 1's bitset, region x0=0 w=64 — (10,50) set, (40,7) clear.
  const store = new Store(dbPath);
  const rows = store.seenOf(pid);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].town_id, 1);
  const bits = rows[0].bits;
  const bitAt = (x, y) => (bits[(y * 64 + x) >> 3] >> ((y * 64 + x) & 7)) & 1;
  assert.equal(bitAt(10, 50), 1, 'the stood-on tile is remembered on disk');
  assert.equal(bitAt(40, 7), 0, 'unseen country is not');
  store.close();
  // And the next visit's welcome carries the same memory back.
  const second = await startTestServer({ ...DARK_OFF, dbPath });
  t.after(() => second.handle.close());
  const ticket = await enterPlayer(second.base, cred);
  const conn2 = await tryConnect(second.wsBase, ticket);
  assert.equal(conn2.opened, true);
  await waitFor(() => conn2.msgs.some((m) => m.t === 'w'));
  const w = conn2.msgs.find((m) => m.t === 'w');
  assert.deepEqual(w.tw, [[28, 30]], 'the welcome names the town hearts');
  assert.deepEqual(w.rg, [[0, 64]], 'and the memory regions');
  const mem = Buffer.from(w.sn['1'], 'base64');
  assert.equal((mem[(50 * 64 + 10) >> 3] >> ((50 * 64 + 10) & 7)) & 1, 1, 'the memory survives the visit');
  conn2.ws.close();
});

test('the light itself survives a restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-dark2-'));
  const dbPath = path.join(dir, 'world.db');
  const first = await startTestServer({ ...DARK_OFF, dbPath });
  const t0 = Date.now();
  first.handle.internals.dark.stamp(20, 20, 2, 3_600_000, t0);
  first.handle.internals.dark.alphaPeace.Wolfwood = t0;
  await first.handle.close();
  const second = await startTestServer({ ...DARK_OFF, dbPath });
  t.after(() => second.handle.close());
  assert.equal(second.handle.internals.dark.isLitAt(20, 20), true, 'stamped light is still there after a restart');
  assert.equal(second.handle.internals.dark.alphaPeace.Wolfwood, t0, 'and the peace is remembered');
});

test('the Stone of the Promise: words only, nothing attached', async (t) => {
  const { handle, base, wsBase } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  const entry = handle.internals.objList.find((o) => o[0] === 7);
  assert.deepEqual(entry, [7, 48, 14, 'The Stone of the Promise'], 'one stone, west of the fellowship stones');
  freezeAll(handle);
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Reader', 'lorekeeper');
  p.x = 47.5; p.y = 14.5;
  await waitFor(() => { const s = lastState(conn); return s && s.me.prompt && s.me.prompt[0] === 'stone'; });
  assert.deepEqual(lastState(conn).me.prompt, ['stone', 'Read the Stone of the Promise']);
  const renown0 = p.renown, xp0 = p.xp;
  const gear0 = handle.store.gearOf(p.id).length;
  conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => notes(conn).some((n) => n.includes('The Light One will return, and banish all shadow.')));
  assert.equal(p.renown, renown0, 'reading grants no standing');
  assert.equal(p.xp, xp0, 'reading grants no progress');
  assert.equal(handle.store.gearOf(p.id).length, gear0, 'reading grants no gear');
  assert.equal(handle.store.db.prepare('SELECT COUNT(*) AS n FROM notable_claims').get().n, 0, 'reading claims nothing — there is nothing to claim');
  conn.ws.close();
});

test('the wire carries the new faces: class look, armor, and monster variants', async (t) => {
  const { handle, base, wsBase } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  freezeAll(handle);
  for (const m of handle.internals.monsters) {
    assert.ok(m.variant >= 0 && m.variant <= 2, 'every monster has a variant');
    if (m.kind === 3) assert.ok(m.variant <= 1, 'trolls come in two builds');
    if (m.alpha) assert.equal(m.variant, m.kind === 3 ? 1 : 2, 'alphas wear the grandest build');
  }
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Thornward', 'warden');
  await waitFor(() => { const s = lastState(conn); return s && s.ps.some((e) => e[0] === p.id && e.length >= 13); });
  const mine = lastState(conn).ps.find((e) => e[0] === p.id);
  assert.equal(mine[11], 2, 'the wardrobe key on the wire is the class index (warden) — looks follow the class');
  assert.equal(mine[12], 0, 'armor index on the wire (cloth coat)');
  p.x = 40.5; p.y = 7.5; // into the Warrens, where goblins stand in his light
  await waitFor(() => { const s = lastState(conn); return s && s.ms.length > 0; });
  for (const e of lastState(conn).ms) assert.equal(e.length, 7, 'monster entries carry a variant');
  conn.ws.close();
});

test('the privacy page names the new keeping', async (t) => {
  const { handle, base } = await startTestServer(DARK_OFF);
  t.after(() => handle.close());
  const res = await fetch(base + '/privacy');
  assert.equal(res.status, 200);
  const txt = await res.text();
  assert.ok(txt.includes('seen_tiles'), 'the seen-map is named');
  assert.ok(txt.includes('remembered map'), 'and named again in the deletion list');
  assert.ok(txt.includes('currently lit by heroes'), 'the light state in world_meta is named');
});

'use strict';
// The rebuild round (Dec 31, 2026): death leaves a fallen bundle
// and is announced; the full-screen garden view plants, waters,
// and harvests square by square.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

function parkMonsters(handle, except = []) {
  let i = 0;
  for (const m of handle.internals.monsters) {
    if (except.includes(m)) continue;
    m.x = 3.5 + (i % 8); m.y = 3.5; i++;
    m.moveCdUntil = Date.now() + 600_000; m.biteCdUntil = Date.now() + 600_000;
  }
}
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));
const send = (conn, m) => conn.ws.send(JSON.stringify(m));

test('death: the fallen bundle spills, is announced three ways, holds light, and belongs to its owner alone (item 55)', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const I = handle.internals;
  const victim = await joinPlayer(handle, base, wsBase, makeCredential(), 'Fallen');
  const witness = await joinPlayer(handle, base, wsBase, makeCredential(), 'Finder');
  // The victim carries pouch goods — and arrows, which never spill.
  handle.store.addSeed(victim.p.id, 'garden', 3);
  handle.store.addSeed(victim.p.id, 'sapling', 1);
  handle.store.addStack(victim.p.id, 'berries', 2);
  handle.store.addPouchAcorns(victim.p.id, 2); // golden acorns
  handle.store.addStack(victim.p.id, 'arrow', 5);
  // Stage the fall in the Goblin Warrens: a goblin at the hero's
  // shoulder, the hero one bite from falling.
  const lair = I.zones().find((z) => z.name === 'Goblin Warrens').lair;
  Object.assign(victim.p, { x: lair.x + 0.5, y: lair.y + 0.5 });
  victim.p.hp = 1;
  const gob = I.monsters.find((m) => m.kind === 0);
  parkMonsters(handle, [gob]);
  Object.assign(gob, { x: victim.p.x + 0.8, y: victim.p.y });
  gob.home = { x: Math.floor(gob.x), y: Math.floor(gob.y) };
  gob.deadUntil = 0; gob.moveCdUntil = 0; gob.biteCdUntil = 0;

  // (c) the fallen hero's own screen marks the moment.
  await waitFor(() => victim.conn.msgs.some((m) => m.t === 'death'));
  const death = victim.conn.msgs.find((m) => m.t === 'death');
  assert.match(death.place, /Goblin Warrens/, 'the death notice names where they fell');
  assert.equal(death.bundle, true, 'and that a bundle waits');
  // The wake: back at the green, whole again, pouch emptied of goods.
  const town = I.world.towns[0];
  await waitFor(() => Math.hypot(victim.p.x - (town.cx + 0.5), victim.p.y - (town.cy + 0.5)) < 2.5);
  assert.equal(victim.p.hp, victim.p.maxHp ?? victim.p.hp, 'the wake restores');
  assert.deepEqual(handle.store.seedsOf(victim.p.id), { sapling: 0, garden: 0, flowers: 0 }, 'the seeds spilled');
  assert.equal(handle.store.stackCount(victim.p.id, 'berries'), 0, 'the produce spilled');
  assert.equal(handle.store.pouchAcorns(victim.p.id), 0, 'the golden acorns spilled');
  assert.equal(handle.store.stackCount(victim.p.id, 'arrow'), 5, 'arrows NEVER spill');

  // The bundle itself: at the fall, labeled, holding exactly the goods.
  const bundles = handle.store.allBundles();
  assert.equal(bundles.length, 1);
  const b = bundles[0];
  assert.equal(b.owner_name, 'Fallen');
  assert.equal(b.x, Math.floor(lair.x + 0.5)); assert.equal(b.y, Math.floor(lair.y + 0.5));
  const held = Object.fromEntries(Object.entries(b.contents).filter(([, n]) => n > 0));
  assert.deepEqual(held, { sapling: 1, garden: 3, berries: 2, acorns: 2 }, 'pouch goods only — no gear, no arrows');
  // It appears in the world object list, labeled with the name.
  assert.ok(I.world && handle.store.bundleAt(b.x, b.y), 'the bundle waits in the world');

  // (a) the broadcast reached everyone else online, naming hero + place.
  await waitFor(() => witness.conn.msgs.some((m) => m.t === 'note' && /Fallen fell/.test(m.text) && /Goblin Warrens/.test(m.text)));
  // (b) the board carries the news.
  Object.assign(witness.p, { x: town.board_x - 1, y: town.board_y });
  send(witness.conn, { t: 'board' });
  await waitFor(() => {
    const bd = [...witness.conn.msgs].reverse().find((m) => m.t === 'board');
    return bd && Array.isArray(bd.news) && bd.news.some((n) => /Fallen fell/.test(n) && /Goblin Warrens/.test(n));
  });
  // The bundle's tile holds light while it waits.
  await waitFor(() => I.dark.isLitAt(b.x, b.y, Date.now()), 6000);

  // Item 55 (Daniel, Jan 1, 2027): giving, not stealing. Another
  // hero standing at the bundle is told whose it is and that it
  // is not theirs to take — and even a forged 'bundle' deed
  // (bypassing the offer) is refused at the server: the bundle
  // stays, contents intact.
  Object.assign(witness.p, { x: b.x + 0.5, y: b.y + 0.5 });
  await sleep(250);
  act(witness.conn);
  await waitFor(() => witness.conn.msgs.some((m) => m.t === 'note' && /waits for its owner/.test(m.text)));
  assert.equal(handle.store.allBundles().length, 1, 'the bundle still waits after another hero’s Use');
  assert.deepEqual(handle.store.seedsOf(witness.p.id), { sapling: 0, garden: 0, flowers: 0 }, 'the finder keeps nothing');
  // The owner gathers it: everything returns to THEIR pouch.
  Object.assign(victim.p, { x: b.x + 0.5, y: b.y + 0.5 });
  await sleep(250);
  act(victim.conn);
  await waitFor(() => handle.store.allBundles().length === 0);
  assert.deepEqual(handle.store.seedsOf(victim.p.id), { sapling: 1, garden: 3, flowers: 0 }, 'the owner’s seeds come home');
  assert.equal(handle.store.stackCount(victim.p.id, 'berries'), 2, 'and the produce');
  assert.equal(handle.store.pouchAcorns(victim.p.id), 2, 'and the golden acorns');
  victim.conn.ws.close(); witness.conn.ws.close();
});

test('death with an empty pouch: no bundle, and the announcement still sounds', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Emptyhanded');
  const lair = I.zones().find((z) => z.name === 'Goblin Warrens').lair;
  Object.assign(a.p, { x: lair.x + 0.5, y: lair.y + 0.5 });
  a.p.hp = 1;
  const gob = I.monsters.find((m) => m.kind === 0);
  parkMonsters(handle, [gob]);
  Object.assign(gob, { x: a.p.x + 0.8, y: a.p.y });
  gob.home = { x: Math.floor(gob.x), y: Math.floor(gob.y) };
  gob.deadUntil = 0; gob.moveCdUntil = 0; gob.biteCdUntil = 0;
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'death'));
  const death = a.conn.msgs.find((m) => m.t === 'death');
  assert.equal(death.bundle, false, 'nothing carried, nothing spilled');
  assert.equal(handle.store.allBundles().length, 0, 'no bundle waits');
  a.conn.ws.close();
});

test('the garden view: open, plant a chosen square, water one square or all, harvest; a neighbor may water but not plant', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ growMs: 60_000 });
  t.after(() => handle.close());
  const I = handle.internals;
  const owner = await joinPlayer(handle, base, wsBase, makeCredential(), 'Gardener');
  const neighbor = await joinPlayer(handle, base, wsBase, makeCredential(), 'Neighbor');
  const anchor = I.world.plots[0];
  // Claim plot 0 the ordinary way.
  Object.assign(owner.p, { x: anchor.x + 2.5, y: anchor.y + 1.5 });
  act(owner.conn);
  await waitFor(() => handle.store.homesteadByOwner(owner.p.id));
  owner.p.seeds.sapling = 2;
  handle.store.addSeed(owner.p.id, 'sapling', 2);
  // Open the view: 24 cells, marked as the owner's.
  send(owner.conn, { t: 'gopen' });
  await waitFor(() => owner.conn.msgs.some((m) => m.t === 'garden'));
  const view = [...owner.conn.msgs].reverse().find((m) => m.t === 'garden');
  assert.equal(view.plot, 0);
  assert.equal(view.own, true);
  assert.equal(view.cells.length, 20, 'the whole plot, square by square');
  // Plant a sapling in a chosen square (index 7 = row 1, col 2 of 5).
  send(owner.conn, { t: 'gplant', i: 7, seed: 'sapling' });
  await waitFor(() => handle.store.plantingsByPlot(0).length === 1);
  const row = handle.store.plantingsByPlot(0)[0];
  assert.equal(row.x, anchor.x + 2); assert.equal(row.y, anchor.y + 1);
  assert.equal(row.type, 'sapling');
  // Water that one square deeply through the view.
  send(owner.conn, { t: 'gwater', i: 7 });
  await waitFor(() => handle.store.plantingById(row.id).water_until > Date.now() + 20 * 3600_000);
  // Grow it in the keeping, then harvest through the view.
  // Item 71: the harvest gathers the tree's produce (two
  // acorns, by the shake-down table) and the tree STANDS.
  handle.store.setPlantingGarden(row.id, {
    planterId: owner.p.id, homeTownId: 1, growthMs: 130_000,
    anchorAt: Date.now(), waterUntil: Date.now() + 3600_000, lastYieldAt: Date.now() - 9 * 3600_000,
  });
  const before = handle.store.stackCount(owner.p.id, 'berries');
  send(owner.conn, { t: 'gharvest', i: 7 });
  await waitFor(() => handle.store.stackCount(owner.p.id, 'berries') > before
    || handle.store.seedsOf(owner.p.id).sapling > 0
    || handle.store.pouchAcorns(owner.p.id) > 0);
  assert.ok(handle.store.plantingById(row.id), 'the harvest gathered — the tree still stands (item 71)');
  // The neighbor, standing on the same plot: may open and water,
  // may NOT plant.
  Object.assign(neighbor.p, { x: anchor.x + 2.5, y: anchor.y + 1.5 });
  send(neighbor.conn, { t: 'gopen' });
  await waitFor(() => neighbor.conn.msgs.some((m) => m.t === 'garden'));
  const nview = [...neighbor.conn.msgs].reverse().find((m) => m.t === 'garden');
  assert.equal(nview.own, false);
  neighbor.p.seeds.flowers = 1;
  handle.store.addSeed(neighbor.p.id, 'flowers', 1);
  send(neighbor.conn, { t: 'gplant', i: 0, seed: 'flowers' });
  await sleep(400);
  assert.equal(handle.store.plantingsByPlot(0).length, 1, 'a neighbor cannot plant on another’s plot (the tree the harvest left standing is the only planting; the neighbor added none)');
  owner.conn.ws.close(); neighbor.conn.ws.close();
});

test('deleting a hero sweeps their fallen bundles with everything else', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'SoonGone');
  handle.store.addBundle(a.p.id, 'SoonGone', 10, 10, { garden: 2 });
  assert.equal(handle.store.allBundles().length, 1);
  handle.store.deletePlayer(a.p.id);
  assert.equal(handle.store.allBundles().length, 0, 'the bundle is swept with its hero');
  a.conn.ws.close();
});

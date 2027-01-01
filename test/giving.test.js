'use strict';
// Item 48, stage B (Daniel, Jan 1, 2027): cuttings, the chest,
// and provenance. A grown plant cleared from its plot leaves a
// cutting of its own sort; a cutting flows through the
// community chest; a cutting taken as a gift remembers its
// giver; and a cutting plants its sort even on soil that never
// deals it — the gift road, end to end. Death spills cuttings
// with the rest of the pouch, giver's name kept.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { PLOT_ANCHORS } = require('../server');

const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));

async function joinPlayer(handle, base, wsBase, cred, name) {
  const { ticket } = await registerPlayer(base, cred, name, 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
}

async function claimPlot(handle, hero, anchorIdx) {
  Object.assign(hero.p, { x: PLOT_ANCHORS[anchorIdx][0] + 2.5, y: PLOT_ANCHORS[anchorIdx][1] + 1.5 });
  act(hero.conn);
  await waitFor(() => handle.store.homesteadByOwner(hero.p.id));
  return handle.store.homesteadByOwner(hero.p.id);
}

test('cuttings: clearing leaves one, the chest carries it, a gift is remembered, and it plants its sort anywhere', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Giver');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Taker');
  const hsA = await claimPlot(handle, a, 0);
  const hsB = await claimPlot(handle, b, 1);

  // A grows a blueberry bush. Item 71: Use HARVESTS it — the
  // produce is gathered and the bush STANDS. Then A Clears it
  // through the garden sheet, and the clearing leaves the
  // cutting the old final harvest used to leave.
  st.addSeed(a.p.id, 'garden', 2);
  a.p.seeds = st.seedsOf(a.p.id);
  Object.assign(a.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  send(a.conn, { t: 'gplant', i: 0, seed: 'garden' });
  await waitFor(() => st.allPlantings().length === 1);
  const row = st.allPlantings()[0];
  const vA = row.variety;
  const DAY = 86400000;
  st.db.prepare('UPDATE plantings SET planted_at = ?, anchor_at = ?, growth_ms = ?, water_until = ?, last_yield_at = ? WHERE id = ?')
    .run(Date.now() - 400 * DAY, Date.now() - 400 * DAY, 400 * DAY, Date.now() + DAY, Date.now() - 400 * DAY, row.id);
  Object.assign(a.p, { x: row.x + 0.5, y: row.y + 0.5 });
  await sleep(400); // the claim's act set a 250ms deed cooldown; deeds sent inside it are silently (and rightly) ignored
  act(a.conn); // the harvest — a gather now, not a felling
  await waitFor(() => st.stackCount(a.p.id, 'berries') + st.stackCount(a.p.id, 'herbs') > 0);
  assert.equal(st.allPlantings().length, 1, 'the harvest gathered the produce and the bush stands');
  assert.equal(st.stacksLike(a.p.id, 'cut:').length, 0, 'a gather leaves no cutting — cuttings belong to clearing');
  send(a.conn, { t: 'gopen' });
  await sleep(300);
  send(a.conn, { t: 'gclear', i: 0 });
  await waitFor(() => st.allPlantings().length === 0);
  const mine = st.stacksLike(a.p.id, 'cut:');
  assert.equal(mine.length, 1, 'the clearing left exactly one cutting');
  assert.equal(mine[0].item, `cut:garden:${vA}`, 'the cutting is the planting’s own sort');
  assert.equal(mine[0].gift_from, null, 'my own cutting names no giver');

  // A leaves it in the chest; B takes it — and remembers.
  const town = st.db.prepare('SELECT * FROM towns WHERE id = 1').get();
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  send(a.conn, { t: 'chestgive', item: mine[0].item });
  await waitFor(() => st.chestCount(1, mine[0].item) === 1);
  Object.assign(b.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  send(b.conn, { t: 'chesttake', item: mine[0].item });
  await waitFor(() => st.stackCount(b.p.id, mine[0].item) === 1);
  assert.equal(st.stackGiftFrom(b.p.id, mine[0].item), 'Giver', 'a taken cutting remembers its giver');

  // B plants it: the sort AND the giver land in B's garden.
  Object.assign(b.p, { x: PLOT_ANCHORS[1][0] + 2.5, y: PLOT_ANCHORS[1][1] + 1.5 });
  send(b.conn, { t: 'gplant', i: 0, seed: mine[0].item });
  await waitFor(() => st.allPlantings().length === 1);
  const gifted = st.allPlantings()[0];
  assert.equal(gifted.variety, vA, 'the cutting planted its own sort');
  assert.equal(gifted.gift_from, 'Giver', 'the planting carries the giver’s name');
  assert.equal(gifted.plot_id, hsB.plot_id);

  // The gift road: the Wild Lowbush never deals in town soil —
  // but a lowbush cutting, given, plants there all the same.
  assert.equal(I.varietyInTerroir('garden', 57, 'town1'), false, 'town soil never deals the lowbush');
  st.addStack(a.p.id, 'cut:garden:57', 1);
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  send(a.conn, { t: 'chestgive', item: 'cut:garden:57' });
  await waitFor(() => st.chestCount(1, 'cut:garden:57') === 1);
  Object.assign(b.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  send(b.conn, { t: 'chesttake', item: 'cut:garden:57' });
  await waitFor(() => st.stackCount(b.p.id, 'cut:garden:57') === 1);
  Object.assign(b.p, { x: PLOT_ANCHORS[1][0] + 2.5, y: PLOT_ANCHORS[1][1] + 1.5 });
  send(b.conn, { t: 'gplant', i: 1, seed: 'cut:garden:57' });
  await waitFor(() => st.allPlantings().length === 2);
  const low = st.allPlantings().find((r) => r.variety === 57);
  assert.ok(low, 'the lowbush grows in town — because it was given');
  assert.equal(low.gift_from, 'Giver');
  a.conn.ws.close(); b.conn.ws.close();
});

test('cuttings spill at death with their giver’s name, and gathering restores both', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Faller');
  st.addStack(b.p.id, 'cut:flowers:3', 2);
  st.setStackGiftFrom(b.p.id, 'cut:flowers:3', 'Giver');

  // Out in the wild country, beside a goblin, at death's door.
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  assert.ok(gob, 'a goblin exists to do the deed');
  Object.assign(b.p, { x: gob.x + 0.5, y: gob.y + 0.5, hp: 1 });
  await waitFor(() => st.db.prepare('SELECT COUNT(*) AS n FROM bundles WHERE owner_id = ?').get(b.p.id).n === 1, 15000);
  const bundle = st.db.prepare('SELECT * FROM bundles WHERE owner_id = ?').get(b.p.id);
  const contents = JSON.parse(bundle.contents);
  assert.equal(contents.cuts['cut:flowers:3'], 2, 'the cuttings spilled with the pouch');
  assert.equal(contents.cutFrom['cut:flowers:3'], 'Giver', 'the bundle keeps the giver’s name');
  assert.equal(st.stackCount(b.p.id, 'cut:flowers:3'), 0, 'the pouch is empty where they lay');

  // Gathered up again — the hero wakes at the green; walk them
  // back over their bundle and gather.
  await waitFor(() => b.p.hp >= handle.internals.maxHp(b.p));
  Object.assign(b.p, { x: bundle.x + 0.5, y: bundle.y + 0.5 });
  await sleep(400);
  act(b.conn);
  await waitFor(() => st.stackCount(b.p.id, 'cut:flowers:3') === 2);
  assert.equal(st.stackGiftFrom(b.p.id, 'cut:flowers:3'), 'Giver', 'the gathered cutting still names its giver');
  b.conn.ws.close();
});

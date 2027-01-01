// Item 57 (Daniel, Jan 1, 2027): golden acorns get their two
// roads — plant one and a golden oak grows (a permanent
// landmark: never cleared, harvested, or released), or give
// it at the chest. Never money: no sink spends it. Before this
// item the acorn's only road was the chest, and nothing in the
// game said even that where the acorn is held.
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

test('golden acorns: plant a golden oak on a plot and in the wild; the landmark refuses every removal', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Planter');
  st.gatherAcorn(a.p.id); st.gatherAcorn(a.p.id); st.gatherAcorn(a.p.id);
  a.p.pouch = st.pouchAcorns(a.p.id);
  assert.equal(a.p.pouch, 3, 'three golden acorns in the pouch');

  // Claim the plot, stand on it, plant the golden acorn there.
  Object.assign(a.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  act(a.conn);
  await waitFor(() => st.homesteadByOwner(a.p.id));
  const hs = st.homesteadByOwner(a.p.id);
  await sleep(400); // the claim act's cooldown, as ever
  send(a.conn, { t: 'gplant', i: 0, seed: 'acorn' });
  await waitFor(() => st.plantingsByPlot(hs.plot_id).some((pl) => pl.golden === 1));
  const oak = st.plantingsByPlot(hs.plot_id).find((pl) => pl.golden === 1);
  assert.equal(oak.type, 'sapling', 'a golden oak is a tree');
  assert.equal(st.pouchAcorns(a.p.id), 2, 'the pouch spent exactly one acorn');

  // Clear refuses; the oak stands.
  send(a.conn, { t: 'gclear', i: 0 });
  await sleep(500);
  assert.ok(st.plantingAt(oak.x, oak.y), 'clear cannot take a golden oak');

  // Age it grown and due in the store: item 71 — even the
  // golden oak may be GATHERED from (its fruit is produce);
  // what no hand may do is take it out of the ground.
  st.db.prepare('UPDATE plantings SET growth_ms = ?, anchor_at = ?, water_until = ?, last_yield_at = ? WHERE id = ?')
    .run(400 * 86400000, Date.now() - 400 * 86400000, Date.now() + 86400000, Date.now() - 400 * 86400000, oak.id);
  const seedsBefore = st.seedsOf(a.p.id).sapling;
  send(a.conn, { t: 'gharvest', i: 0 });
  await waitFor(() => st.seedsOf(a.p.id).sapling > seedsBefore);
  assert.ok(st.plantingAt(oak.x, oak.y), 'the gather took the fruit — the golden oak stands');

  // The wild road: plant the second acorn on open ground (found
  // the way planting.test.js finds it — grass or forest floor,
  // no town, no plot).
  const I = handle.internals;
  let spot = null;
  for (let y = 8; y < 150 && !spot; y++) {
    for (let x = 8; x < 150; x++) {
      const tile = I.tileAt(x, y);
      if ((tile === '.' || tile === 'f') && !I.isTownGround(x, y) && I.plotIdAt(x, y) < 0) { spot = { x, y }; break; }
    }
  }
  assert.ok(spot, 'open wild ground exists');
  Object.assign(a.p, { x: spot.x + 0.5, y: spot.y + 0.5 });
  const pouchBeforeWild = st.pouchAcorns(a.p.id); // the gather above may have dropped a golden acorn of its own (item 71)
  send(a.conn, { t: 'wildplant', seed: 'acorn' });
  await waitFor(() => st.allPlantings().some((pl) => pl.golden === 1 && pl.plot_id === -1));
  const wildOak = st.allPlantings().find((pl) => pl.golden === 1 && pl.plot_id === -1);
  assert.equal(st.pouchAcorns(a.p.id), pouchBeforeWild - 1, 'the wild planting spent exactly one acorn');

  // Release refuses — at the deed, not only at the offer.
  Object.assign(a.p, { x: wildOak.x + 0.5, y: wildOak.y + 0.5 });
  a.p.releaseArm = { id: wildOak.id, until: Date.now() + 60000 }; // even fully armed
  act(a.conn); await sleep(300); act(a.conn); await sleep(500);
  assert.ok(st.plantingAt(wildOak.x, wildOak.y), 'release cannot take a golden oak');
});

test('golden acorns: the chest road still runs both ways', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Giver');
  const town = handle.internals.world.towns[0];
  st.gatherAcorn(a.p.id);
  a.p.pouch = st.pouchAcorns(a.p.id);
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  send(a.conn, { t: 'chestgive', item: 'acorn' });
  await waitFor(() => st.chestCount(town.id, 'acorn') === 1);
  assert.equal(st.pouchAcorns(a.p.id), 0, 'given is given');
  send(a.conn, { t: 'chesttake', item: 'acorn' });
  await waitFor(() => st.pouchAcorns(a.p.id) === 1);
  assert.equal(st.chestCount(town.id, 'acorn'), 0, 'and taken back whole');
});

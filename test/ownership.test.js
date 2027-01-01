'use strict';
// Item 55, part two (Daniel, Jan 1, 2027): "We want giving not
// stealing." The harvest is the owner's alone — enforced on the
// server, not merely hidden in the client. (Part one, the fallen
// bundle's ownership, is proven in rebuild.test.js.) Watering a
// neighbor's plot stays allowed: that is care, and care is giving.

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

test('no harvesting another hero’s garden: the sheet deed is refused and Use offers no harvest', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const owner = await joinPlayer(handle, base, wsBase, makeCredential(), 'Keeper');
  const neighbor = await joinPlayer(handle, base, wsBase, makeCredential(), 'Neighbor');

  // The owner claims plot 0 and grows a blueberry bush to full.
  Object.assign(owner.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  act(owner.conn);
  await waitFor(() => st.homesteadByOwner(owner.p.id));
  st.addSeed(owner.p.id, 'garden', 1);
  owner.p.seeds = st.seedsOf(owner.p.id);
  send(owner.conn, { t: 'gplant', i: 0, seed: 'garden' });
  await waitFor(() => st.allPlantings().length === 1);
  const row = st.allPlantings()[0];
  const DAY = 86400000;
  st.db.prepare('UPDATE plantings SET planted_at = ?, anchor_at = ?, growth_ms = ?, water_until = ? WHERE id = ?')
    .run(Date.now() - 400 * DAY, Date.now() - 400 * DAY, 400 * DAY, Date.now() + DAY, row.id);

  // (1) The neighbor sends the garden sheet's harvest deed
  // directly, standing on the owner's grown square: refused in
  // plain words, the planting untouched, nothing gained.
  Object.assign(neighbor.p, { x: row.x + 0.5, y: row.y + 0.5 });
  send(neighbor.conn, { t: 'gopen' });
  await sleep(300);
  send(neighbor.conn, { t: 'gharvest', i: 0 });
  await waitFor(() => neighbor.conn.msgs.some((m) => m.t === 'note' && /harvest is the keeper’s own/.test(m.text)));
  assert.equal(st.allPlantings().length, 1, 'the planting stands after the refused harvest');
  assert.equal(st.stackCount(neighbor.p.id, 'berries'), 0, 'the neighbor gained nothing');

  // (2) The neighbor's Use on the owner's grown, watered planting
  // offers no harvest either — the deed leaves the plant standing.
  await sleep(400); // deed cooldown from the gopen/gharvest above
  act(neighbor.conn);
  await sleep(400);
  assert.equal(st.allPlantings().length, 1, 'Use at a neighbor’s grown planting harvests nothing');
  assert.equal(st.stackCount(neighbor.p.id, 'berries'), 0);

  // (3) The owner harvests as ever: the law binds thieves, not
  // keepers. Item 71: her harvest GATHERS the produce — the
  // plant stands even for its keeper; only Clear removes.
  Object.assign(owner.p, { x: row.x + 0.5, y: row.y + 0.5 });
  st.db.prepare('UPDATE plantings SET last_yield_at = ? WHERE id = ?').run(Date.now() - 400 * 86400000, row.id);
  send(owner.conn, { t: 'gopen' });
  await sleep(300);
  send(owner.conn, { t: 'gharvest', i: 0 });
  await waitFor(() => st.stackCount(owner.p.id, 'berries') + st.stackCount(owner.p.id, 'herbs') > 0);
  assert.equal(st.allPlantings().length, 1, 'the keeper gathered — the plant stands (item 71)');
  owner.conn.ws.close(); neighbor.conn.ws.close();
});

'use strict';
// Items 52 + 53 (Daniel, Jan 1, 2027): planting must work the
// way the player sees it. A plot's twenty squares are its
// measure — "full" only when every square grows — and a
// sapling in the pouch must be plantable: on the plot through
// the chooser, and in the wild country through the plant
// action, growing into the named sort its ground deals.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { PLOT_ANCHORS } = require('../server');

const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function joinPlayer(handle, base, wsBase, cred, name) {
  const { ticket } = await registerPlayer(base, cred, name, 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
}

test('item 53: a plot is full only when all twenty squares grow — and a sapling plants there (item 52)', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Planter');
  Object.assign(a.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  act(a.conn);
  await waitFor(() => st.homesteadByOwner(a.p.id));
  const plotId = st.homesteadByOwner(a.p.id).plot_id;
  st.addSeed(a.p.id, 'garden', 20);
  st.addSeed(a.p.id, 'sapling', 2);
  a.p.seeds = st.seedsOf(a.p.id);
  // Fill thirteen squares with berry rows: twelve was the old
  // hidden cap — the thirteenth must plant.
  for (let i = 0; i < 13; i++) {
    send(a.conn, { t: 'gplant', i, seed: 'garden' });
    await waitFor(() => st.countPlantings(plotId) === i + 1);
  }
  // The fourteenth square takes the sapling (item 52's plot path).
  send(a.conn, { t: 'gplant', i: 13, seed: 'sapling' });
  await waitFor(() => st.countPlantings(plotId) === 14);
  const sap = st.allPlantings().find((r) => r.type === 'sapling');
  assert.ok(sap, 'the sapling stands planted on the plot');
  assert.ok(sap.variety != null, 'and it carries the variety its ground dealt');
  // Fill the rest: twenty squares, twenty plantings, THEN full.
  for (let i = 14; i < 20; i++) {
    send(a.conn, { t: 'gplant', i, seed: 'garden' });
    await waitFor(() => st.countPlantings(plotId) === i + 1);
  }
  assert.equal(st.countPlantings(plotId), 20, 'all twenty squares grow');
  a.conn.ws.close();
});

test('items 52+65: in the wild, Use opens the chooser, the pick is what plants, and it grows a named tree', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Wildwood');
  st.addSeed(a.p.id, 'sapling', 2);
  st.addSeed(a.p.id, 'garden', 2);
  a.p.seeds = st.seedsOf(a.p.id);
  // Find open wild ground: grass or forest floor, no town, no
  // plot, well away from the town heart.
  let spot = null;
  for (let y = 8; y < 150 && !spot; y++) {
    for (let x = 8; x < 150; x++) {
      const tile = I.tileAt(x, y);
      if ((tile === '.' || tile === 'f') && !I.isTownGround(x, y) && I.plotIdAt(x, y) < 0) { spot = { x, y }; break; }
    }
  }
  assert.ok(spot, 'open wild ground exists');
  Object.assign(a.p, { x: spot.x + 0.5, y: spot.y + 0.5 });
  // Item 65: the offer is the chooser, not a kind — the prompt
  // names the choosing, and Use answers with the pouch read fresh.
  await waitFor(() => {
    const s = [...a.conn.msgs].reverse().find((m) => m.t === 's' && m.me && m.me.prompt);
    return s && s.me.prompt[0] === 'wildpick' && /choose/.test(s.me.prompt[1] || '');
  });
  await sleep(400);
  act(a.conn);
  await waitFor(() => {
    const wp = [...a.conn.msgs].reverse().find((m) => m.t === 'wildpick');
    return wp && wp.seeds && wp.seeds.sapling === 2 && wp.seeds.garden === 2;
  });
  // The pick is what plants: choose the sapling, though the pouch
  // holds garden seeds too — a named tree goes in, one sapling spent.
  a.conn.ws.send(JSON.stringify({ t: 'wildplant', seed: 'sapling' }));
  await waitFor(() => st.allPlantings().some((r) => r.plot_id === -1 && r.type === 'sapling'));
  const wild = st.allPlantings().find((r) => r.plot_id === -1 && r.type === 'sapling');
  assert.ok(wild.variety != null && I.varietyDisplay('sapling', wild.variety), 'the wild sapling grows toward a named sort: ' + I.varietyDisplay('sapling', wild.variety));
  assert.equal(st.seedsOf(a.p.id).sapling, 1, 'one sapling spent, one remains');
  assert.equal(st.seedsOf(a.p.id).garden, 2, 'the unpicked kind is untouched');
  a.conn.ws.close();
});

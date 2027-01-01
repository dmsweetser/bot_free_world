// Item 48, stage C (Daniel, Jan 1, 2027): togetherness — care
// made visible, and light that pools. A neighbor's watering
// leaves a signed trace the owner hears on entering; heroes
// standing near one another carry a wider ring than either
// carries alone (+35% per nearby hero, capped at two friends).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  startTestServer, registerPlayer, makeCredential, tryConnect, waitFor,
} = require('./helper');
const WebSocket = require('ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { PLOT_ANCHORS } = require('../server');
function notesOf(conn) {
  return conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);
}
async function joinPlayer(handle, base, wsBase, cred, name, cls = 'gardener') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true, `${name} connects`);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

test('care traces: a neighbor’s watering is told to the keeper, once', async (t) => {
  const handle0 = await startTestServer({});
  const { handle, base, wsBase } = handle0;
  t.after(() => handle.close());
  const st = handle.store;
  const owner = await joinPlayer(handle, base, wsBase, makeCredential(), 'Keeper');
  const neighbor = await joinPlayer(handle, base, wsBase, makeCredential(), 'Neighbor');

  // The keeper claims plot 0 and plants a bush.
  Object.assign(owner.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  owner.conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => st.homesteadByOwner(owner.p.id));
  st.addSeed(owner.p.id, 'garden', 1);
  owner.p.seeds = st.seedsOf(owner.p.id);
  owner.conn.ws.send(JSON.stringify({ t: 'gplant', i: 0, seed: 'garden' }));
  await waitFor(() => st.allPlantings().length === 1);
  const row = st.allPlantings()[0];

  // The neighbor waters it (the garden sheet's deed, standing
  // on the keeper's plot) — twice, to prove the trace dedupes.
  Object.assign(neighbor.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  await sleep(300);
  neighbor.conn.ws.send(JSON.stringify({ t: 'gwater', i: 0 }));
  await waitFor(() => st.unshownCareNotes(owner.p.id).length === 1);
  const trace = st.unshownCareNotes(owner.p.id)[0];
  assert.equal(trace.tenderName, 'Neighbor', 'the trace is signed by the tender');
  assert.ok(trace.label.length > 0, 'the trace names the planting');
  await sleep(300);
  neighbor.conn.ws.send(JSON.stringify({ t: 'gwater', i: 0 }));
  await sleep(400);
  assert.equal(st.unshownCareNotes(owner.p.id).length, 1, 'a second watering leaves no second unshown trace');

  // The keeper opens her garden and hears of it — once.
  owner.conn.msgs.length = 0;
  owner.conn.ws.send(JSON.stringify({ t: 'gopen' }));
  await waitFor(() => notesOf(owner.conn).some((n) => n.includes('Neighbor watered your')));
  assert.equal(st.unshownCareNotes(owner.p.id).length, 0, 'told is told — the trace is marked shown');
  owner.conn.ws.close(); neighbor.conn.ws.close();
});

test('light pools: near heroes widen each other’s ring — capped, and never the town’s', async (t) => {
  const handle0 = await startTestServer({});
  const { handle, base, wsBase } = handle0;
  t.after(() => handle.close());
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Alone');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Beside');
  const c = await joinPlayer(handle, base, wsBase, makeCredential(), 'Third');
  const d = await joinPlayer(handle, base, wsBase, makeCredential(), 'Fourth');
  const bust = () => { for (const q of [a, b, c, d]) q.p._poolAt = 0; };
  Object.assign(a.p, { x: 300.5, y: 80.5 });
  Object.assign(b.p, { x: 340.5, y: 80.5 });
  Object.assign(c.p, { x: 380.5, y: 80.5 });
  Object.assign(d.p, { x: 420.5, y: 80.5 });
  bust();
  assert.equal(I.poolRingOf(a.p), 5.5, 'alone, the ring is the ring');
  Object.assign(b.p, { x: 303.5, y: 80.5 }); // three tiles off
  bust();
  assert.equal(I.poolRingOf(a.p), 7.4, 'a friend near: 5.5 pooled by a third again (7.4)');
  assert.equal(I.poolRingOf(b.p), 7.4, 'the pooling is mutual');
  Object.assign(c.p, { x: 301.5, y: 82.5 });
  bust();
  assert.equal(I.poolRingOf(a.p), 9.4, 'two friends: the cap (9.4)');
  Object.assign(d.p, { x: 299.5, y: 79.5 });
  bust();
  assert.equal(I.poolRingOf(a.p), 9.4, 'a third friend adds no more — the cap holds');
  Object.assign(b.p, { x: 340.5, y: 80.5 });
  Object.assign(c.p, { x: 380.5, y: 80.5 });
  Object.assign(d.p, { x: 420.5, y: 80.5 });
  bust();
  assert.equal(I.poolRingOf(a.p), 5.5, 'friends gone, the ring is one’s own again');
  a.conn.ws.close(); b.conn.ws.close(); c.conn.ws.close(); d.conn.ws.close();
});

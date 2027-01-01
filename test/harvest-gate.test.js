// Item 74 (Daniel, Jan 1, 2027): no harvest when there's
// nothing to harvest. The world prompt offers a garden
// harvest only when produce is genuinely due and the plant
// is drinking — the same test the server enforces — and the
// garden feed's produce flag agrees. A dry plant offers
// water; a bearing plant offers the garden sheet, whose
// message says it is still bearing.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  startTestServer, registerPlayer, makeCredential, tryConnect, waitFor,
} = require('./helper');
const { PLOT_ANCHORS } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function joinPlayer(handle, base, wsBase, cred, name) {
  const { ticket } = await registerPlayer(base, cred, name, 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
}
const lastAct = (conn) => {
  const ss = conn.msgs.filter((m) => m.t === 's' && m.me && m.me.prompt);
  return ss.length ? { kind: ss[ss.length - 1].me.prompt[0], label: ss[ss.length - 1].me.prompt[1] } : null;
};

test('the harvest offer exists only when there is something to harvest', async (t) => {
  const handle0 = await startTestServer({});
  const { handle, base, wsBase } = handle0;
  t.after(() => handle.close());
  const st = handle.store;
  const hero = await joinPlayer(handle, base, wsBase, makeCredential(), 'Gatekeeper');
  Object.assign(hero.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  hero.conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => st.homesteadByOwner(hero.p.id));
  st.addSeed(hero.p.id, 'garden', 1);
  hero.p.seeds = st.seedsOf(hero.p.id);
  hero.conn.ws.send(JSON.stringify({ t: 'gplant', i: 0, seed: 'garden' }));
  await waitFor(() => st.allPlantings().length === 1);
  const row = st.allPlantings()[0];
  // Grow it fully, watered, but NOT due (just yielded).
  const now = Date.now();
  st.db.prepare('UPDATE plantings SET planted_at = ?, growth_ms = ?, water_until = ?, last_yield_at = ? WHERE id = ?')
    .run(now - 400 * 86400000, 400 * 86400000, now + 86400000, now, row.id);
  // Stand on the planting's own tile and read the offer.
  Object.assign(hero.p, { x: row.x + 0.5, y: row.y + 0.5 });
  await sleep(600);
  let act = lastAct(hero.conn);
  assert.ok(act && act.kind !== 'harvest', `grown but still bearing: no harvest offered (got ${act && act.kind})`);
  // Due now — the offer appears.
  st.db.prepare('UPDATE plantings SET last_yield_at = ? WHERE id = ?').run(now - 9 * 3600000, row.id);
  await sleep(600);
  act = lastAct(hero.conn);
  assert.equal(act && act.kind, 'harvest', 'due and drinking: the harvest is offered');
  // Dry — the offer is water, not a harvest of air.
  st.db.prepare('UPDATE plantings SET water_until = ? WHERE id = ?').run(now - 1000, row.id);
  await sleep(600);
  act = lastAct(hero.conn);
  assert.equal(act && act.kind, 'water', 'due but dry: water is offered, not harvest');
  // And the server refuses a forged harvest against the dry plant.
  const before = st.stackCount(hero.p.id, 'berries') + st.stackCount(hero.p.id, 'herbs');
  hero.conn.ws.send(JSON.stringify({ t: 'gharvest', i: 0 }));
  await sleep(500);
  const after = st.stackCount(hero.p.id, 'berries') + st.stackCount(hero.p.id, 'herbs');
  assert.equal(after, before, 'a forged harvest against an empty plant takes nothing');
  hero.conn.ws.close();
});

'use strict';
// Item 64 (Daniel, Jan 1, 2027): trees show fruit you can't pick —
// the orchard's gold dots pulsed with no deed behind them, and a
// grown planted tree drew no fruit at all while its acorns only
// ever arrived silently. Now the picture is true: a grown,
// watered wild tree bears acorns any hero may shake down, under
// the forage law (each hero once per regrow window; the boughs
// empty for that hero until it fruits again), and the orchard's
// fruit is taken by a deed, never by lingering.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));
const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const promptOf = (conn) => {
  const s = [...conn.msgs].reverse().find((m) => m.t === 's' && m.me && m.me.prompt);
  return s ? s.me.prompt : null;
};

async function joinPlayer(handle, base, wsBase, cred, name) {
  const { ticket } = await registerPlayer(base, cred, name, 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
}

test('a grown wild tree bears acorns: shake it down once, and the boughs are bare — for you', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ treeFruitMs: 60_000 });
  t.after(() => handle.close());
  const st = handle.store;
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Shaker');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Second');

  // Plant a wild sapling on open ground, then age it grown+watered.
  let spot = null;
  for (let y = 8; y < 150 && !spot; y++) {
    for (let x = 8; x < 150; x++) {
      const tile = I.tileAt(x, y);
      if ((tile === '.' || tile === 'f') && !I.isTownGround(x, y) && I.plotIdAt(x, y) < 0) { spot = { x, y }; break; }
    }
  }
  st.addSeed(a.p.id, 'sapling', 1);
  a.p.seeds = st.seedsOf(a.p.id);
  Object.assign(a.p, { x: spot.x + 0.5, y: spot.y + 0.5 });
  send(a.conn, { t: 'wildplant', seed: 'sapling' });
  await waitFor(() => st.allPlantings().some((r) => r.plot_id === -1 && r.type === 'sapling'));
  const tree = st.allPlantings().find((r) => r.plot_id === -1 && r.type === 'sapling');
  const DAY = 86400000;
  st.db.prepare('UPDATE plantings SET planted_at = ?, anchor_at = ?, growth_ms = ?, water_until = ? WHERE id = ?')
    .run(Date.now() - 400 * DAY, Date.now() - 400 * DAY, 400 * DAY, Date.now() + DAY, tree.id);

  // The offer names the shake-down; the deed drops two acorns.
  await waitFor(() => { const pr = promptOf(a.conn); return pr && pr[0] === 'treefruit'; });
  const before = st.seedsOf(a.p.id).sapling;
  await sleep(400);
  act(a.conn);
  await waitFor(() => st.seedsOf(a.p.id).sapling === before + 2);
  assert.ok(a.conn.msgs.some((m) => m.t === 'note' && /boughs are bare/.test(m.text)), 'the deed says the tree is bare now');

  // For THIS hero the boughs stay bare: the next offer is the
  // owner's own business (release), not another shake.
  await sleep(400);
  const pr2 = promptOf(a.conn);
  assert.ok(!pr2 || pr2[0] !== 'treefruit', 'no second shake for the same hero in the window');

  // But the tree still bears for ANOTHER hero — the forage law
  // rests a source per gatherer, never for the world.
  Object.assign(b.p, { x: tree.x + 0.5, y: tree.y + 0.5 });
  await waitFor(() => { const pr = promptOf(b.conn); return pr && pr[0] === 'treefruit'; });
  const bBefore = st.seedsOf(b.p.id).sapling;
  await sleep(400);
  act(b.conn);
  await waitFor(() => st.seedsOf(b.p.id).sapling === bBefore + 2);
  a.conn.ws.close(); b.conn.ws.close();
});

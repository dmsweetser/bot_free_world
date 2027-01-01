'use strict';
// Item 63 (Daniel, Jan 1, 2027): "We still have yet to get a bow."
// The audit: a notable cache gives gear 35% of the time; under the
// old "kinder shelf," a bowless hero's gear roll went 12% to a
// class exclusive, then half to the ranged shelf and half to the
// whole shelf (a quarter of it ranged) — about a 19% chance of a
// bow per cache, five caches for even odds, and a real chance of
// none after eight. The fix: while a hero holds no ranged weapon,
// the first cache gear they open IS a ranged weapon, outright.
// The gear roll (35%) is the only luck left.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { WEAPON_BY_ID } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));

async function joinPlayer(handle, base, wsBase, cred, name) {
  const { ticket } = await registerPlayer(base, cred, name, 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
}

test('the first cache gear a bowless hero opens is a ranged weapon, outright', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const I = handle.internals;
  const hero = await joinPlayer(handle, base, wsBase, makeCredential(), 'Bowless');
  const nb = I.world.notables[0];
  assert.ok(nb, 'the world has a notable to open');

  // Force the gear roll to land (0.1 < 0.35). Under the old law
  // this same roll went to a class exclusive (0.1 < 0.12) — a
  // melee treasure for most classes, and the bow stayed fabled.
  const realRandom = Math.random;
  Math.random = () => 0.1;
  try {
    Object.assign(hero.p, { x: nb.x + 0.5, y: nb.y + 0.5 });
    await sleep(300);
    act(hero.conn);
    await waitFor(() => st.gearOf(hero.p.id).length > 2); // starter pair + the find
  } finally {
    Math.random = realRandom;
  }
  const found = st.gearOf(hero.p.id).map((g) => g.def).filter((d) => !['hedge-knife', 'cloth-coat'].includes(d));
  assert.equal(found.length, 1);
  const def = WEAPON_BY_ID[found[0]];
  assert.ok(def && def.ranged, `the first cache gear is ranged (got ${found[0]})`);

  // Once the hero can shoot, the guarantee lets go: the same
  // forced roll now follows the common table (an exclusive, at
  // this roll) instead of forcing the ranged shelf again.
  const nb2 = I.world.notables[1];
  assert.ok(nb2, 'a second notable for the second act');
  Math.random = () => 0.1;
  try {
    Object.assign(hero.p, { x: nb2.x + 0.5, y: nb2.y + 0.5 });
    await sleep(300);
    act(hero.conn);
    await waitFor(() => st.gearOf(hero.p.id).length > 3);
  } finally {
    Math.random = realRandom;
  }
  const second = st.gearOf(hero.p.id).map((g) => g.def).filter((d) => !['hedge-knife', 'cloth-coat'].includes(d) && d !== found[0]);
  assert.equal(second.length, 1);
  hero.conn.ws.close();
});

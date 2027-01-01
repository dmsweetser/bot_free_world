'use strict';
// Throwing away (Daniel, Jan 1, 2027): a pack good can be
// discarded from the pack — destroyed, gone for good, NOT
// dropped on the ground. The whole stack goes at once; the
// pack feed refreshes with the deed; nothing lands in the
// world (no bundle, ever); gear refuses — it is not thrown
// away (an exclusive travels by gift through the chest, the
// rest stays earned); a toss of something not held speaks
// plainly and changes nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');

const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);
const lastInv = (conn) => [...conn.msgs].reverse().find((m) => m.t === 'inv');

async function joinPlayer(handle, base, wsBase, cred, name) {
  const { ticket } = await registerPlayer(base, cred, name, 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
}

test('toss: the whole stack is destroyed, nothing drops, gear refuses', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Tosser');
  const id = a.p.id;

  // A pack worth throwing away, seeded through the store.
  st.addStack(id, 'berries', 5);
  st.addStack(id, 'arrow', 7);
  st.addSeed(id, 'garden', 3);
  st.addStack(id, 'cut:garden:5', 2);
  st.setStackGiftFrom(id, 'cut:garden:5', 'Some Giver');
  st.addPouchAcorns(id, 4);
  const bow = st.addGear('short-bow', { ownerId: id });
  assert.ok(bow && bow.id, 'gear seeded');
  const bundlesBefore = I.objList.filter((o) => o[0] === 8).length;
  const rowCount = (item) => st.db.prepare('SELECT COUNT(*) AS c FROM inventory WHERE player_id = ? AND item = ?').get(id, item).c;

  // Berries: the whole stack, the row itself gone, the feed true.
  send(a.conn, { t: 'toss', item: 'berries' });
  await waitFor(() => st.stackCount(id, 'berries') === 0);
  assert.equal(rowCount('berries'), 0, 'the berries row is deleted, not zeroed');
  assert.ok(notes(a.conn).some((x) => /throw away all 5 baskets of berries — gone for good/.test(x)), 'the note names the whole stack and its end');
  assert.equal(lastInv(a.conn).stack.berries, 0, 'the pack feed refreshes with the deed');
  await sleep(300); // the shared action cooldown, honored between deeds

  // Arrows: a stack the chest never carries — still throwable.
  send(a.conn, { t: 'toss', item: 'arrow' });
  await waitFor(() => st.stackCount(id, 'arrow') === 0);
  assert.equal(a.p.arrows, 0, 'the arrow cache on the hero reads 0');
  await sleep(300);

  // Seeds ride the same table; the pouch readout follows.
  send(a.conn, { t: 'toss', item: 'garden' });
  await waitFor(() => st.seedCount(id, 'garden') === 0);
  assert.equal(a.p.seeds.garden, 0, 'the seed pouch reads 0 after the toss');
  await sleep(300);

  // A cutting: the gifted stack goes, provenance and all.
  send(a.conn, { t: 'toss', item: 'cut:garden:5' });
  await waitFor(() => st.stacksLike(id, 'cut:').length === 0);
  assert.equal(rowCount('cut:garden:5'), 0, 'the cutting row is deleted');
  await sleep(300);

  // Golden acorns: the spendable pouch empties; the lifetime
  // count on the player row is history, and stays.
  const lifeBefore = st.db.prepare('SELECT acorns FROM players WHERE id = ?').get(id).acorns;
  send(a.conn, { t: 'toss', item: 'acorn' });
  await waitFor(() => st.pouchAcorns(id) === 0);
  assert.equal(a.p.pouch, 0, 'the pouch reads empty');
  assert.equal(st.db.prepare('SELECT acorns FROM players WHERE id = ?').get(id).acorns, lifeBefore, 'the lifetime acorn count is untouched');
  await sleep(300);

  // Nothing fell: no bundle object exists that did not before.
  assert.equal(I.objList.filter((o) => o[0] === 8).length, bundlesBefore, 'no bundle dropped — the goods are gone, not spilled');

  // Gear refuses, by name of its law, and stays in the pack.
  const gearBefore = st.gearOf(id).length;
  send(a.conn, { t: 'toss', item: 'short-bow' });
  await waitFor(() => notes(a.conn).some((x) => /not thrown away/.test(x)));
  assert.equal(st.gearOf(id).length, gearBefore, 'the gear stays in the pack, the bow among it');
  await sleep(300);

  // Something not held: a plain refusal, and nothing changes.
  send(a.conn, { t: 'toss', item: 'herbs' });
  await waitFor(() => notes(a.conn).some((x) => /No herb bundles in your pack to throw away/.test(x)));
  assert.equal(st.stackCount(id, 'herbs'), 0, 'still no herbs — nothing conjured, nothing lost');
});

'use strict';
// Throwing away (Daniel, Jan 1, 2027; scope settled the same
// day): GEAR ONLY. A weapon or armor piece in the pack can be
// discarded — destroyed, gone for good, NOT dropped on the
// ground — staffs and all; an equipped piece leaves the hand
// first, by the chest's own pattern, and an exclusive's end is
// spoken with its weight. Everything else in the pack is
// protected: the consumable foods, golden acorns and ordinary
// acorns, seeds, cuttings, cut blooms, and arrows are eaten,
// planted, shot, or given — never thrown away — and a forged
// toss aimed at any of them is refused plainly, the thing
// intact. A toss of gear not held speaks plainly too.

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

test('toss: gear is destroyed; everything else refuses and stays', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const st = handle.store;
  const I = handle.internals;
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Tosser');
  const id = a.p.id;

  // A full pack, seeded through the store.
  st.addStack(id, 'berries', 5);
  st.addStack(id, 'honeycomb', 3);
  st.addStack(id, 'herbs', 2);
  st.addStack(id, 'arrow', 7);
  st.addStack(id, 'blooms', 6);
  st.addSeed(id, 'garden', 3);
  st.addSeed(id, 'sapling', 2);
  st.addStack(id, 'cut:garden:5', 2);
  st.setStackGiftFrom(id, 'cut:garden:5', 'Some Giver');
  st.addPouchAcorns(id, 4);
  const bow = st.addGear('short-bow', { ownerId: id });
  const pot = st.addGear('the-iron-pot', { ownerId: id }); // the Gardener's own weapon
  const apron = st.addGear('hearthkeepers-apron', { ownerId: id }); // the Gardener's own armor
  const chestWand = st.addGear('rowan-wand', { townId: 1 }); // rests in a chest — not held
  assert.ok(bow.id && pot.id && apron.id && chestWand.id, 'gear seeded');
  const bundlesBefore = I.objList.filter((o) => o[0] === 8).length;
  const rowCount = (item) => st.db.prepare('SELECT COUNT(*) AS c FROM inventory WHERE player_id = ? AND item = ?').get(id, item).c;
  const gearCount = () => st.gearOf(id).length;
  const onlyGear = (x) => /That is not thrown away — only gear is thrown away\./.test(x);

  // --- the protected edge: food refuses in its own words ----
  send(a.conn, { t: 'toss', item: 'berries' });
  await waitFor(() => notes(a.conn).some((x) => /Food is never thrown away/.test(x)));
  assert.equal(st.stackCount(id, 'berries'), 5, 'the berries stay — food is not thrown away');
  assert.equal(rowCount('berries'), 1, 'the berries row is untouched');
  send(a.conn, { t: 'toss', item: 'honeycomb' });
  await waitFor(() => notes(a.conn).filter((x) => /Food is never thrown away/.test(x)).length >= 2);
  assert.equal(st.stackCount(id, 'honeycomb'), 3, 'the honeycomb stays');
  send(a.conn, { t: 'toss', item: 'herbs' });
  await waitFor(() => notes(a.conn).filter((x) => /Food is never thrown away/.test(x)).length >= 3);
  assert.equal(st.stackCount(id, 'herbs'), 2, 'the herb bundles stay');

  // --- the protected edge: every other good refuses too -----
  send(a.conn, { t: 'toss', item: 'arrow' });
  await waitFor(() => notes(a.conn).some(onlyGear));
  assert.equal(st.stackCount(id, 'arrow'), 7, 'the arrows stay — they are shot, not thrown away');
  send(a.conn, { t: 'toss', item: 'acorn' });
  await waitFor(() => notes(a.conn).filter(onlyGear).length >= 2);
  assert.equal(st.pouchAcorns(id), 4, 'the golden acorns stay in the pouch');
  send(a.conn, { t: 'toss', item: 'sapling' });
  await waitFor(() => notes(a.conn).filter(onlyGear).length >= 3);
  assert.equal(st.seedCount(id, 'sapling'), 2, 'the ordinary acorns (sapling seed) stay');
  send(a.conn, { t: 'toss', item: 'garden' });
  await waitFor(() => notes(a.conn).filter(onlyGear).length >= 4);
  assert.equal(st.seedCount(id, 'garden'), 3, 'the garden seeds stay');
  send(a.conn, { t: 'toss', item: 'cut:garden:5' });
  await waitFor(() => notes(a.conn).filter(onlyGear).length >= 5);
  assert.equal(st.stackCount(id, 'cut:garden:5'), 2, 'the cutting stays, provenance and all');
  send(a.conn, { t: 'toss', item: 'blooms' });
  await waitFor(() => notes(a.conn).filter(onlyGear).length >= 6);
  assert.equal(st.stackCount(id, 'blooms'), 6, 'the cut blooms stay');

  // Nothing fell through all of that: no bundle, ever.
  assert.equal(I.objList.filter((o) => o[0] === 8).length, bundlesBefore, 'no bundle dropped — nothing was spilled or lost');

  // --- the gear edge: pieces are destroyed, by name ---------
  const gearBefore = gearCount();
  send(a.conn, { t: 'toss', item: `gear:${bow.id}` });
  await waitFor(() => st.getGear(bow.id) === null);
  assert.equal(gearCount(), gearBefore - 1, 'the bow leaves the pack');
  assert.ok(notes(a.conn).some((x) => /throw away the Short Bow — gone for good/.test(x)), 'the note names the piece and its end');
  assert.ok(lastInv(a.conn).gear.every(([gid]) => gid !== bow.id), 'the pack feed drops the bow at once');
  assert.equal(lastInv(a.conn).stack.berries, 5, 'the same feed still holds the protected berries (read from the store)');
  await sleep(300);

  // An equipped exclusive: the hand empties first (the chest's
  // pattern), then the piece is destroyed — no ghost grip.
  send(a.conn, { t: 'equip', id: pot.id });
  await waitFor(() => a.p.wItem && a.p.wItem.id === pot.id);
  send(a.conn, { t: 'toss', item: `gear:${pot.id}` });
  await waitFor(() => st.getGear(pot.id) === null);
  assert.equal(a.p.wItem, null, 'the hand is empty — the equipped piece was put away by the deed');
  assert.equal(a.p.wDef.id, 'bare-hands', 'the hero fights bare-handed again, not with a ghost');
  assert.ok(notes(a.conn).some((x) => /throw away The Iron Pot — your calling’s own treasure, gone for good/.test(x)), 'an exclusive’s end is spoken with its weight');
  await sleep(300);

  // An unequipped exclusive armor goes the same way.
  send(a.conn, { t: 'toss', item: `gear:${apron.id}` });
  await waitFor(() => st.getGear(apron.id) === null);
  assert.ok(notes(a.conn).some((x) => /throw away the Hearthkeeper's Apron — your calling’s own treasure, gone for good/.test(x)), 'the apron’s end is named too');
  await sleep(300);

  // --- the refusals: not held, not yours, not a key ---------
  const gearNow = gearCount();
  send(a.conn, { t: 'toss', item: 'gear:999999' });
  await waitFor(() => notes(a.conn).some((x) => /not in your pack to throw away/.test(x)));
  assert.equal(gearCount(), gearNow, 'a forged gear toss changes nothing');
  send(a.conn, { t: 'toss', item: `gear:${chestWand.id}` });
  await waitFor(() => notes(a.conn).filter((x) => /not in your pack to throw away/.test(x)).length >= 2);
  assert.ok(st.getGear(chestWand.id), 'the chest’s wand is untouched — it was never in the pack');

  send(a.conn, { t: 'toss', item: 'short-bow' });
  await waitFor(() => notes(a.conn).filter(onlyGear).length >= 7);
  assert.equal(gearCount(), gearNow, 'a bare def name conjures nothing and loses nothing');
});

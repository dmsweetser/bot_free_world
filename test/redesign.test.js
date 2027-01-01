'use strict';
// The class redesign (Daniel, Dec 31, 2026): kits abolished, the
// heft law for universal gear, class exclusives with their marks,
// boons remapped to classes with earned boons preserved, and the
// Iron Pot's conk. The live-journey assertions live in
// phasec.test.js; this file carries the pure math and the marks.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const {
  WEAPON_BY_ID, ARMOR_BY_ID, BOONS, BOON_BY_ID, ALL_BOONS,
  heftFraction, NATIVE_HEFT, isExclusive, EXCLUSIVE_IDS, mayBear, lawOf,
  ALPHA_DROPS, xpNeed, MAX_LEVEL,
} = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);

test('heft fractions: at or below native is full, one step 70%, two steps 45%', () => {
  const light = { heft: 'light' }, medium = { heft: 'medium' }, heavy = { heft: 'heavy' };
  // Warden — native Heavy: everything serves fully.
  for (const d of [light, medium, heavy]) assert.equal(heftFraction(d, 'warden'), 1);
  // Wayfarer — native Medium: Heavy is one step up.
  assert.equal(heftFraction(light, 'wayfarer'), 1, 'below native is full');
  assert.equal(heftFraction(medium, 'wayfarer'), 1, 'at native is full');
  assert.equal(heftFraction(heavy, 'wayfarer'), 0.7, 'one step above is 70%');
  // Lorekeeper and Gardener — native Light: Medium one step, Heavy two.
  for (const cls of ['lorekeeper', 'gardener']) {
    assert.equal(heftFraction(light, cls), 1);
    assert.equal(heftFraction(medium, cls), 0.7, `${cls} with Medium: 70%`);
    assert.equal(heftFraction(heavy, cls), 0.45, `${cls} with Heavy: 45%`);
  }
  assert.deepEqual(NATIVE_HEFT, { warden: 'heavy', wayfarer: 'medium', lorekeeper: 'light', gardener: 'light' });
});

test('heft applied: damage and protection round the same way (the 9 → 6 case)', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { effAtk, effDef } = handle.internals;
  // Daniel's own example: Protection 9 → 6 in a one-step-up hand
  // (9 × 0.7 = 6.3 → 6). No catalog piece has def 9, so the law is
  // proven on the pieces that exist, at every step:
  const fake = (cls, wDef, aDef) => ({ cls, level: 1, wDef, aDef, fx: {} });
  // Star-silver Mail, def 7: Warden 7 · Wayfarer 5 (4.9→5) · Gardener 3 (3.15→3)
  assert.equal(effDef(fake('warden', null, ARMOR_BY_ID['star-silver-mail'])), 5 + 7);
  assert.equal(effDef(fake('wayfarer', null, ARMOR_BY_ID['star-silver-mail'])), 2 + 5);
  assert.equal(effDef(fake('gardener', null, ARMOR_BY_ID['star-silver-mail'])), 2 + 3);
  // Broadsword, dmg 8: Warden 8 · Wayfarer 6 (5.6→6) · Lorekeeper 4 (3.6→4)
  assert.equal(effAtk(fake('warden', WEAPON_BY_ID['wardens-broadsword'], null)), 6 + 8);
  assert.equal(effAtk(fake('wayfarer', WEAPON_BY_ID['wardens-broadsword'], null)), 7 + 6);
  assert.equal(effAtk(fake('lorekeeper', WEAPON_BY_ID['wardens-broadsword'], null)), 11 + 4);
  // Below native is never a bonus: a Warden with a Hedge Knife gets its honest 0.
  assert.equal(effAtk(fake('warden', WEAPON_BY_ID['hedge-knife'], null)), 6);
  // The numbers the pack promises are the numbers combat uses — the
  // same effAtk/effDef the strike and the bite call.
  const { conn, p } = await (async () => {
    const { ticket } = await registerPlayer(base, makeCredential(), 'Reckoner', 'gardener');
    const c = await tryConnect(wsBase, ticket);
    await waitFor(() => [...handle.internals.players.values()].some((q) => q.name === 'Reckoner'));
    return { conn: c, p: [...handle.internals.players.values()].find((q) => q.name === 'Reckoner') };
  })();
  const mail = handle.store.addGear('ring-mail', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: mail.id }));
  await waitFor(() => p.aDef.id === 'ring-mail');
  assert.equal(effDef(p), 2 + 2, 'Ring Mail on a Gardener: protection 4 → 2 (two steps up, 45%)');
  conn.ws.close();
});

test('the exclusives: one weapon and one armor per class, marked, top-tier, in the finest drops', () => {
  const byClass = {};
  for (const id of EXCLUSIVE_IDS) {
    const def = WEAPON_BY_ID[id] || ARMOR_BY_ID[id];
    assert.ok(def && def.only, `${id} carries its mark`);
    byClass[def.only] = byClass[def.only] || { w: 0, a: 0 };
    if (WEAPON_BY_ID[id]) byClass[def.only].w++; else byClass[def.only].a++;
    assert.equal(heftFraction(def, def.only), 1, `${id} serves its own class fully`);
    for (const cls of ['wayfarer', 'lorekeeper', 'warden', 'gardener']) {
      if (cls === def.only) continue;
      assert.equal(mayBear(def, cls), false, `${id} refuses a ${cls}`);
      assert.equal(heftFraction(def, cls), 0, `${id} would serve a ${cls} not at all`);
    }
    assert.equal(lawOf(def), `${def.only[0].toUpperCase() + def.only.slice(1)} only`);
  }
  assert.deepEqual(Object.keys(byClass).sort(), ['gardener', 'lorekeeper', 'warden', 'wayfarer']);
  for (const cls of Object.keys(byClass)) assert.deepEqual(byClass[cls], { w: 1, a: 1 }, `${cls}: one weapon, one armor`);
  // The Gardener's weapon is the Pot, and it conks.
  const pot = WEAPON_BY_ID['the-iron-pot'];
  assert.equal(pot.only, 'gardener');
  assert.ok(pot.daze > 0 && pot.dazeMs > 0, 'the Pot carries its daze');
  // Stats in line with the existing top tier (Star-forged 10, Star-silver 7).
  assert.ok(WEAPON_BY_ID['oathkeeper'].dmg >= 10, 'Oathkeeper stands with the top steel');
  assert.ok(ARMOR_BY_ID['oathworn-mail'].def >= 7, 'the Oathworn Mail stands with the top armor');
  // Every exclusive can enter the world from an alpha's table.
  const inDrops = new Set(ALPHA_DROPS.flatMap((d) => d.gear.map((g) => g[0])));
  for (const id of EXCLUSIVE_IDS) assert.ok(inDrops.has(id), `${id} is in an alpha drop table`);
  // Universal gear carries no mark and refuses nobody.
  for (const def of [...Object.values(WEAPON_BY_ID), ...Object.values(ARMOR_BY_ID)]) {
    if (def.only) continue;
    for (const cls of ['wayfarer', 'lorekeeper', 'warden', 'gardener']) assert.equal(mayBear(def, cls), true);
    assert.equal(lawOf(def), 'Any class may bear it');
    assert.ok(['light', 'medium', 'heavy'].includes(def.heft), `${def.id} has a heft`);
  }
});

test('boons remapped: each class offers a pair at every rung to 50 (item 61); every old boon still resolves', () => {
  assert.deepEqual(Object.keys(BOONS).sort(), ['gardener', 'lorekeeper', 'warden', 'wayfarer'], 'boons are keyed by class, not kit');
  // Item 69 (Jan 1, 2027): the silent boons were removed, so a
  // rung may now offer two, one, or — where both were silence —
  // none, and say so. Offered counts per class after removal:
  const OFFERED = { wayfarer: 93, warden: 95, lorekeeper: 87, gardener: 86 };
  for (const [cls, levels] of Object.entries(BOONS)) {
    assert.equal(levels.length, 49, `${cls}: boon years 2 through 50 — nine from Dec 31, 2026, forty more from item 61`);
    for (const pair of levels) assert.ok(pair.length >= 0 && pair.length <= 2, `${cls}: a rung offers what honestly remains`);
    const ids = levels.flatMap((pair) => pair.map((b) => b.id));
    assert.equal(new Set(ids).size, OFFERED[cls], `${cls}: no boon is offered twice on one ladder`);
  }
  assert.deepEqual(BOONS.wayfarer[0].map((b) => b.id), ['roadwise', 'sure-shot']);
  assert.deepEqual(BOONS.warden[0].map((b) => b.id), ['briar-swing', 'patrol-step']);
  // Item 69: lorekeeper's first rung keeps only Star-Sight
  // (Well-Remembered was silent); the gardener's first rung is
  // bare — both its boons were silence.
  assert.deepEqual(BOONS.lorekeeper[0].map((b) => b.id), ['star-sight']);
  assert.deepEqual(BOONS.gardener[0].map((b) => b.id), []);
  // The book after item 69: 392 − the 31 silent boons Daniel
  // ordered removed. (The kit era's truly-working archive —
  // roads-end and its kin — still resolves for heroes who hold
  // them; untroubled, night-walker, trailcraft, fletcher, and
  // sowers-blessing were among the silent, and are gone.)
  assert.equal(ALL_BOONS.length, 361);
  assert.equal(Object.keys(BOON_BY_ID).length, 361);
  for (const id of ['roads-end']) {
    assert.ok(BOON_BY_ID[id], `${id} still resolves`);
  }
  for (const id of ['untroubled', 'night-walker', 'trailcraft', 'fletcher', 'sowers-blessing']) {
    assert.equal(BOON_BY_ID[id], undefined, `${id} was silent, and is removed`);
  }
  // Star-Sight carries the wider ring now (fx.ring) — the
  // Star-reader's tool, folded into its boon.
  assert.equal(BOON_BY_ID['star-sight'].fx.ring, 1);
});

test('the ladder: fifty rungs (item 61), the first nine at their Dec 31 prices, overflow at the top for the Tending', async (t) => {
  // The curve, in the open: rungs 1–9 keep 40, 110, 200, … 1160
  // — 4,560 to level 10, exactly as before — then each rung
  // costs 4% more than the last: 1400 at 10, ~2,072 at 20,
  // ~6,463 at 49; 137,594 standing in all.
  assert.equal(MAX_LEVEL, 50);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map(xpNeed), [40, 110, 200, 310, 440, 590, 760, 950, 1160]);
  assert.equal([1, 2, 3, 4, 5, 6, 7, 8, 9].reduce((s, l) => s + xpNeed(l), 0), 4560);
  assert.equal(xpNeed(10), 1400);
  assert.equal(xpNeed(20), 2072);
  assert.equal(xpNeed(49), 6463);
  assert.equal(Array.from({ length: 49 }, (_, i) => xpNeed(i + 1)).reduce((s, n) => s + n, 0), 137594);
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const join = async (name) => {
    const { ticket } = await registerPlayer(base, makeCredential(), name, 'wayfarer');
    const conn = await tryConnect(wsBase, ticket);
    await waitFor(() => [...handle.internals.players.values()].some((q) => q.name === name));
    return { conn, p: [...handle.internals.players.values()].find((q) => q.name === name) };
  };
  // An elder at the top: standing lands as OVERFLOW, level and
  // health stop climbing, renown keeps counting.
  const e = await join('Elder Tending');
  const ep = e.p;
  ep.level = 50; ep.pending = 0; ep.xp = 0; ep.overflow = 0;
  const hpTop = handle.internals.maxHp(ep);
  // Earn the honest way: fell a goblin on its own ground (town
  // ground is sanctuary — no fighting there, by law).
  const g = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  const rn0 = ep.renown;
  for (let i = 0; i < 16 && ep.overflow <= 0; i++) {
    ep.x = g.x - 1; ep.y = g.y; g.hp = 1;
    ep.face = { x: 1, y: 0 }; // facing is a vector here; the goblin stands east
    e.conn.ws.send(JSON.stringify({ t: 'hit' }));
    await sleep(300);
  }
  assert.ok(ep.overflow > 0, 'a kill at the top accrues overflow, not levels');
  assert.equal(ep.level, 50, 'the ladder has ended — no fifty-first rung');
  assert.equal(ep.xp, 0, 'nothing banks toward a level that does not exist');
  assert.ok(ep.renown > rn0, 'renown still counts at the top');
  assert.equal(handle.internals.maxHp(ep), hpTop, 'health stops climbing too');
  // Pour it in at the chest: the town's Tending grows, the
  // ledger names the gift, the giver's overflow empties, and
  // renown answers (standing, never power).
  const town = handle.internals.world.towns[0];
  ep.x = town.chest_x + 0.5; ep.y = town.chest_y + 1.5;
  ep.overflow = 160; // staged: enough to cross lanterns AND flower beds
  const rn1 = ep.renown;
  e.conn.ws.send(JSON.stringify({ t: 'tend' }));
  await waitFor(() => (town.tending || 0) >= 160, 4000, 'the pour lands in the town');
  assert.equal(ep.overflow, 0, 'the pour empties the overflow');
  assert.ok(ep.renown > rn1, 'pouring grows renown');
  const ledger = handle.store.chestLedgerRecent(town.id, 4);
  assert.ok(ledger.some((l) => l.item === 'tending' && l.qty === 160 && l.player_id === ep.id), 'the ledger names the gift');
  // The town wears it: lantern objects stand, flower beds bloom.
  assert.ok(handle.internals.objList.some((o) => o[0] === 9), 'lanterns stand on the green');
  const gridStr = handle.store.getWorldMeta('grid');
  const W2 = handle.internals.world.w;
  const flowerTiles = [[-4, -2], [-4, 2], [4, -2], [4, 2], [-2, -4], [2, -4], [-2, 4], [2, 4]]
    .filter(([dx, dy]) => gridStr[(town.cy + dy) * W2 + (town.cx + dx)] === 'w');
  assert.ok(flowerTiles.length >= 1, 'a flower bed blooms at the ring (on whichever ring tile the ground allowed)');
  // A hero below the ladder is untouched by all of it.
  const y = await join('Young Climber');
  const yp = y.p;
  assert.equal(yp.level, 1); assert.equal(yp.overflow || 0, 0);
  yp.x = town.chest_x + 0.5; yp.y = town.chest_y + 1.5;
  y.conn.ws.send(JSON.stringify({ t: 'tend' }));
  await sleep(300);
  assert.ok(notes(y.conn).some((n) => n.includes('no overflow yet')), 'the young are told plainly, and nothing moves');
});

test('the Pot conks: a landed blow can leave a foe dazed and harmless', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { ticket } = await registerPlayer(base, makeCredential(), 'Conker', 'gardener');
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((q) => q.name === 'Conker'));
  const p = [...handle.internals.players.values()].find((q) => q.name === 'Conker');
  const pot = handle.store.addGear('the-iron-pot', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: pot.id }));
  await waitFor(() => p.wDef.id === 'the-iron-pot');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  gob.x = p.x + 1; gob.y = p.y;
  gob.moveCdUntil = Date.now() + 600_000; gob.biteCdUntil = Date.now() + 600_000;
  gob.deadUntil = 0; gob.hp = gob.maxHp; gob.dazedUntil = 0;
  p.face = { x: 1, y: 0 };
  const realRandom = Math.random;
  Math.random = () => 0; // the conk chance comes up — once, for this blow
  try {
    p.atkCdUntil = 0;
    conn.ws.send(JSON.stringify({ t: 'hit' }));
    await waitFor(() => gob.dazedUntil > Date.now(), 2000);
  } finally {
    Math.random = realRandom;
  }
  assert.ok(notes(conn).some((n) => n.includes('Conked')), 'the striker is told');
  assert.ok(gob.hp > 0, 'the goblin lives — dazed, not felled');
  // While dazed it does not bite: stand in its teeth and take nothing.
  const hp0 = p.hp;
  gob.biteCdUntil = 0;
  await sleep(250);
  assert.equal(p.hp, hp0, 'a dazed foe deals no contact damage');
  conn.ws.close();
});

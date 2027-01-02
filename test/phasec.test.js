'use strict';
// Phase C — RPG breadth: named gear and the pack, the swing and the
// arrow, boons by class that wait in the panel, named country with
// its alphas. (The gear law itself — heft, exclusives, the chest's
// one exception — was settled by the class redesign and is asserted
// here and in redesign.test.js.) All against local throwaway
// servers, as always.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  makeCredential, buildAttestation, post, registerPlayer,
  tryConnect, waitFor, startTestServer,
} = require('./helper');
const { b64uEncode, b64uDecode } = require('../lib/b64u');
const { Store } = require('../lib/store');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);
const lastState = (conn) => [...conn.msgs].reverse().find((m) => m.t === 's');
const lastInv = (conn) => [...conn.msgs].reverse().find((m) => m.t === 'inv');

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

// Stand a monster still beside the hero, facing it, ready to be hit.
function stageTarget(handle, p, m, dx = 1, dy = 0) {
  const now = Date.now();
  m.x = p.x + dx; m.y = p.y + dy;
  m.moveCdUntil = now + 600_000; m.biteCdUntil = now + 600_000;
  m.deadUntil = 0; if (m.hp <= 0) m.hp = m.maxHp;
  p.face = { x: Math.sign(dx) || 0, y: Math.sign(dy) || (dx ? 0 : 1) };
  p.atkCdUntil = 0;
  return m;
}
const strike = (conn, p) => { p.atkCdUntil = 0; conn.ws.send(JSON.stringify({ t: 'hit' })); };

// A stretch of open grass with a clear run east — a fair shooting lane.
function openLane(handle) {
  const { tileAt } = handle.internals;
  for (let y = 4; y < 58; y++) for (let x = 4; x < 52; x++) {
    let clear = true;
    for (let dx = 0; dx <= 6 && clear; dx++) if (tileAt(x + dx, y) !== '.') clear = false;
    if (clear) return { x: x + 0.5, y: y + 0.5 };
  }
  throw new Error('no open lane in the Vale');
}

test('migration: tiers become the equivalent named gear, equipped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-gear-'));
  const dbPath = path.join(dir, 'old.db');
  const raw = new (require('better-sqlite3'))(dbPath);
  raw.exec(`CREATE TABLE players (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, color INTEGER NOT NULL DEFAULT 120,
    class TEXT NOT NULL DEFAULT 'wayfarer', level INTEGER NOT NULL DEFAULT 1,
    xp INTEGER NOT NULL DEFAULT 0, renown INTEGER NOT NULL DEFAULT 0,
    weapon_tier INTEGER NOT NULL DEFAULT 0, armor_tier INTEGER NOT NULL DEFAULT 0,
    acorns INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL DEFAULT 0);`);
  raw.prepare("INSERT INTO players (id, name, class, weapon_tier, armor_tier) VALUES (1, 'Veteran', 'warden', 3, 2)").run();
  raw.prepare("INSERT INTO players (id, name, class, weapon_tier, armor_tier) VALUES (2, 'Green', 'gardener', 1, 1)").run();
  raw.close();

  const store = new Store(dbPath);
  const vet = store.getPlayer(1);
  const vetGear = store.gearOf(1);
  assert.equal(vetGear.length, 2);
  assert.equal(vetGear.find((g) => g.id === vet.weapon_item).def, 'star-forged-blade', 'weapon tier 3 → the Star-forged Blade, in hand');
  assert.equal(vetGear.find((g) => g.id === vet.armor_item).def, 'ring-mail', 'armor tier 2 → Ring Mail, worn');
  const greenGear = store.gearOf(2);
  assert.equal(greenGear.find((g) => g.id === store.getPlayer(2).weapon_item).def, 'huntsmans-blade', 'tier 1 weapon → Huntsman’s Blade');
  assert.equal(greenGear.find((g) => g.id === store.getPlayer(2).armor_item).def, 'leather-jerkin', 'tier 1 armor → Leather Jerkin');
  store.close();
  // Idempotent: a second open mints nothing new.
  const again = new Store(dbPath);
  assert.equal(again.gearOf(1).length, 2);
  assert.equal(again.gearOf(2).length, 2);
  again.close();
});

test('starters are items: a new hero holds a Hedge Knife and wears a Cloth Coat', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Newblade', 'warden');
  const inv = lastInv(conn);
  assert.ok(inv, 'the pack arrives on entry');
  // gear wire: [id, kind, defIdx, eq] — defIdx indexes the catalogs
  const knife = inv.gear.find((g) => g[1] === 0 && g[2] === 0);
  const coat = inv.gear.find((g) => g[1] === 1 && g[2] === 0);
  assert.ok(knife && knife[3] === 'w', 'Hedge Knife (weapon idx 0) is in hand');
  assert.ok(coat && coat[3] === 'a', 'Cloth Coat (armor idx 0) is worn');
  await waitFor(() => lastState(conn));
  const s = lastState(conn);
  assert.equal(s.me.wd, 0);
  assert.equal(s.me.ad, 0);
  assert.equal(p.wDef.id, 'hedge-knife');
  conn.ws.close();
});

test('the heft law: universal gear never refuses — heft decides how well it serves; exclusives keep their mark', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { effAtk, effDef } = handle.internals;
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Pell', 'gardener');
  const sword = handle.store.addGear('wardens-broadsword', { ownerId: p.id });
  const mail = handle.store.addGear('star-silver-mail', { ownerId: p.id });
  // The Warden's Broadsword (Heavy) goes into a Gardener's hand
  // without argument — but a Gardener's native heft is Light, two
  // steps below: the blade serves at 45% (damage 8 → 4).
  conn.ws.send(JSON.stringify({ t: 'equip', id: sword.id }));
  await waitFor(() => p.wDef.id === 'wardens-broadsword');
  assert.ok(notes(conn).some((n) => n.includes("You take up the Warden's Broadsword")));
  assert.ok(!notes(conn).some((n) => n.includes('may not')), 'no refusal is spoken for universal gear');
  assert.equal(handle.store.getPlayer(p.id).weapon_item, sword.id);
  assert.equal(effAtk(p), 6 + 4, 'gardener atk 6 + broadsword at 45% (8 → 4)');
  // The Long Bow (Medium, one step above a Gardener) serves at 70%.
  const bow = handle.store.addGear('long-bow', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: bow.id }));
  await waitFor(() => p.wDef.id === 'long-bow');
  assert.equal(effAtk(p), 6 + 6, 'long bow at 70% (8 → 6)');
  // Armor obeys the same law now: the Star-silver Mail (Heavy) goes
  // ON a Gardener — at 45% of its protection (7 → 3).
  conn.ws.send(JSON.stringify({ t: 'equip', id: mail.id }));
  await waitFor(() => p.aDef.id === 'star-silver-mail');
  await waitFor(() => notes(conn).some((n) => n.includes('You wear the Star-silver Mail now')));
  assert.ok(!notes(conn).some((n) => n.includes('may not wear')), 'the old armor refusal is gone');
  assert.equal(effDef(p), 2 + 3, 'gardener def 2 + star-silver at 45% (7 → 3)');
  assert.equal(handle.store.getPlayer(p.id).armor_item, mail.id);
  // The EXCLUSIVES keep the mark: Oathkeeper refuses a Gardener
  // outright, and the refusal names whose it is.
  const oath = handle.store.addGear('oathkeeper', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: oath.id }));
  await waitFor(() => notes(conn).some((n) => n.includes('may not bear')));
  const refusal = notes(conn).find((n) => n.includes('may not bear'));
  assert.ok(refusal.includes('Oathkeeper'), refusal);
  assert.ok(refusal.includes('Warden'), 'the refusal names who may: ' + refusal);
  assert.equal(p.wDef.id, 'long-bow', 'the refused blade stays out of hand');
  // …while the Gardener's own marked treasure serves at full effect.
  const pot = handle.store.addGear('the-iron-pot', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: pot.id }));
  await waitFor(() => p.wDef.id === 'the-iron-pot');
  assert.equal(effAtk(p), 6 + 9, 'the Iron Pot at full effect in a Gardener’s hands (9)');
  conn.ws.close();
});

test('a bow looses a real arrow: it flies, it spends, it lands — and a tree stops it', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Robin', 'wayfarer');
  const bow = handle.store.addGear('short-bow', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: bow.id }));
  await waitFor(() => p.wDef.id === 'short-bow');
  handle.store.addStack(p.id, 'arrow', 5);
  p.arrows = 5;
  Object.assign(p, openLane(handle));
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  stageTarget(handle, p, gob, 4, 0);
  // Other wanderers are scenery here, and an arrow takes the first
  // monster it meets — walk the rest far away and hold them there,
  // so the lane stays the lane. (This test used to flake whenever a
  // goblin happened to be standing in, or wandered into, the lane.)
  for (const m of handle.internals.monsters) {
    if (m !== gob) { m.x = 5.5; m.y = 55.5; m.moveCdUntil = Date.now() + 600_000; m.biteCdUntil = Date.now() + 600_000; }
  }
  const hp0 = gob.hp;
  strike(conn, p);
  await waitFor(() => handle.store.stackCount(p.id, 'arrow') === 4, 2000);
  await waitFor(() => gob.hp < hp0 || gob.deadUntil > Date.now(), 3000);
  assert.ok(gob.hp < hp0 || gob.deadUntil > Date.now(), 'the arrow found the goblin at range');
  // Empty quiver: the note names where arrows come from.
  handle.store.takeStack(p.id, 'arrow', 4);
  p.arrows = 0;
  strike(conn, p);
  await waitFor(() => notes(conn).some((n) => n.includes('quiver is empty')));
  assert.ok(notes(conn).some((n) => n.includes('coppice')), 'the note names the coppice');
  // A tree stops an arrow cold.
  handle.store.addStack(p.id, 'arrow', 2);
  p.arrows = 2;
  const { tileAt } = handle.internals;
  let tree = null;
  outer: for (let y = 4; y < 58; y++) for (let x = 4; x < 58; x++) {
    if (tileAt(x, y) !== 'T') continue;
    if (tileAt(x - 1, y) === '.' && tileAt(x - 2, y) === '.' && tileAt(x - 3, y) === '.' && tileAt(x + 1, y) === '.') { tree = { x, y }; break outer; }
  }
  assert.ok(tree, 'an open shot at a lone tree exists');
  Object.assign(p, { x: tree.x - 2.5, y: tree.y + 0.5 });
  stageTarget(handle, p, gob, 4.5, 0); // the goblin stands just past the tree
  gob.hp = gob.maxHp;
  const hpBefore = gob.hp;
  strike(conn, p);
  await sleep(700);
  assert.equal(gob.hp, hpBefore, 'the tree took the arrow, not the goblin');
  assert.equal(handle.internals.projectiles.length, 0, 'the arrow is spent');
  conn.ws.close();
});

test('a sling needs no ammunition', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Slinger', 'gardener');
  const sling = handle.store.addGear('sling', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: sling.id }));
  await waitFor(() => p.wDef.id === 'sling');
  Object.assign(p, openLane(handle));
  p.face = { x: 1, y: 0 };
  p.atkCdUntil = 0;
  conn.ws.send(JSON.stringify({ t: 'hit' }));
  await waitFor(() => handle.internals.projectiles.length >= 1, 1500);
  assert.equal(handle.internals.projectiles[0].kind, 1, 'a stone, not a shaft');
  conn.ws.close();
});

test('the fall of a monster pays out its table: gear and arrows are found things', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Lucky', 'wayfarer');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  stageTarget(handle, p, gob, 1, 0);
  gob.hp = 5; // one good swing from the Hedge Knife (10) ends it
  const realRandom = Math.random;
  Math.random = () => 0; // every honest chance comes up — once, for this kill
  try {
    strike(conn, p);
    await waitFor(() => gob.deadUntil > Date.now(), 2000);
  } finally {
    Math.random = realRandom;
  }
  const defs = handle.store.gearOf(p.id).map((g) => g.def);
  assert.ok(defs.includes('woodmans-hatchet'), 'the goblin’s hatchet is in the pack: ' + defs.join(','));
  assert.ok(defs.includes('vale-longknife'), 'the goblin’s longknife is in the pack');
  assert.ok(handle.store.stackCount(p.id, 'arrow') >= 1, 'its arrows were gathered');
  assert.ok(lastInv(conn), 'the pack was re-sent after the find');
  conn.ws.close();
});

test('boons by class: no kit at the gate, and the level waits for its choice', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ xpNeedFn: () => 5 });
  t.after(() => handle.close());
  // Registration carries no kit anymore — a stray kit field in the
  // body is simply not a thing the gate knows.
  const cred = makeCredential();
  const start = await post(base, '/auth/register/start', { name: 'Classed', cls: 'warden', kit: 'thorns' });
  assert.equal(start.status, 200);
  const att = buildAttestation(cred, { challenge: b64uDecode(start.json.publicKey.challenge) });
  const fin = await post(base, '/auth/register/finish', {
    session: start.json.session,
    response: { id: b64uEncode(cred.credId), attestationObject: b64uEncode(att.attestationObject), clientDataJSON: b64uEncode(att.clientDataJSON) },
  });
  assert.equal(fin.status, 200);
  const row = handle.store.getPlayer(handle.store.getCredential(fin.json.credId).player_id);
  assert.equal(row.kit, null, 'the gate keeps no kit — the class is the type');

  // The first level-up offers the CLASS's pair directly: for a
  // Wayfarer at level 2, Roadwise (the Pathfinder line) or Sure
  // Shot (the Wildbow line).
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Late', 'wayfarer');
  // Two gathers earn the level's standing — from two DIFFERENT
  // bushes: forage rests per hero now (item 14), so one bush will
  // not serve the same hands twice in a window.
  const gardenNodes = handle.internals.forageNodes.filter((n) => n.type === 'berries'); // berry bushes (item 31)
  for (let i = 0; i < 2; i++) {
    const node = gardenNodes[i];
    for (const k of handle.internals.forageReady.keys()) handle.internals.forageReady.set(k, Date.now() + 3_600_000);
    handle.internals.forageReady.set(node.y * 8192 + node.x, 0);
    Object.assign(p, { x: node.x + 0.5, y: node.y + 0.5 });
    p.actCdUntil = 0;
    conn.ws.send(JSON.stringify({ t: 'act' }));
    await sleep(120);
  }
  await waitFor(() => lastState(conn) && lastState(conn).me.pb, 3000);
  const pb = lastState(conn).me.pb;
  assert.equal(pb.kit, undefined, 'the offer carries no kit step');
  assert.deepEqual(pb.opts.map((o) => o[2]), ['roadwise', 'sure-shot'], 'the Wayfarer’s level-2 pair, one from each old line');
  assert.equal(p.level, 1, 'the level has NOT landed — it waits');
  conn.ws.send(JSON.stringify({ t: 'boon', i: 0 }));
  await waitFor(() => p.level === 2, 3000);
  assert.deepEqual(p.boons, ['roadwise'], 'the boon is taken and permanent');
  const stored = handle.store.getPlayer(p.id);
  assert.equal(stored.level, 2);
  assert.equal(stored.kit, null);
  assert.deepEqual(JSON.parse(stored.boons), ['roadwise']);
  assert.equal(stored.pending_levels, 0);
  assert.equal(p.hp, handle.internals.maxHp(p), 'the choosing completes the level — and heals');
  conn.ws.close();
});

test('grandfathered boons: what was earned under the old kit law keeps its effect', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Elder', 'warden');
  // Boons a hero could only have earned through the old kits —
  // including ones the class tables no longer offer at all.
  handle.store.setCharacter(p.id, {
    level: 4, xp: 0, renown: 0,
    boons: ['the-hedge-holds', 'wrath-of-thorns', 'roads-end'],
    pending: 0,
  });
  // fxOf reads the archive, not the offer tables: every earned
  // boon still counts, offered or not. (Untroubled once stood
  // here as the fourth — it was a silent boon, deter having no
  // consumer anywhere, and item 69 removed it from the book
  // entirely; nothing it "did" is lost, for it did nothing.)
  const fx = handle.internals.fxOf({ boons: ['the-hedge-holds', 'wrath-of-thorns', 'roads-end'] });
  assert.equal(fx.ward, 3, 'The Hedge Holds still wards');
  assert.equal(fx.haste, 0.25, 'Wrath of Thorns still hastens');
  assert.equal(fx.bow, 2, 'Road’s End still grants its bow reach — though no table offers it now');
});

test('named country: zones stock their own tables, alphas hold their lairs, roads stay safe', async (t) => {
  const { handle } = await startTestServer();
  t.after(() => handle.close());
  const I = handle.internals;
  const zones = I.zones();
  assert.deepEqual(zones.map((z) => z.name), ['Goblin Warrens', 'Wolfwood', 'Hollow Webs', "The Troll's Hill"]);
  const warrens = zones.find((z) => z.name === 'Goblin Warrens');
  assert.equal(I.zoneNameAt(warrens.lair.x, warrens.lair.y), 'Goblin Warrens');
  const town = I.world.towns[0];
  assert.equal(I.zoneNameAt(town.cx, town.cy), '', 'the green is no zone’s country');
  const { tileAt } = I;
  for (const m of I.monsters) {
    const t0 = tileAt(m.home.x, m.home.y);
    assert.ok(t0 !== 'd' && t0 !== '=', `no monster camps a road (kind ${m.kind} at ${m.home.x},${m.home.y})`);
  }
  for (const z of zones) {
    const mine = I.monsters.filter((m) => m.zone === z);
    const want = Object.values(z.spawns).reduce((a, b) => a + b, 0);
    assert.ok(mine.filter((m) => !m.alpha).length >= want, `${z.name} stocks its table (${mine.length} present)`);
    const alpha = mine.find((m) => m.alpha);
    assert.ok(alpha, `${z.name} has its alpha`);
    assert.equal(alpha.alpha, z.alphaName);
    assert.ok(alpha.maxHp > [14, 20, 16, 60][z.alphaKind], 'the alpha is greater than its kin');
    assert.ok(Math.hypot(alpha.home.x - z.lair.x, alpha.home.y - z.lair.y) <= 4.5, 'the alpha holds its lair');
    const lairObj = I.objList.find((o) => o[0] === 6 && o[1] === z.lair.x && o[2] === z.lair.y);
    assert.ok(lairObj, `${z.name}’s lair stands in the world`);
  }
});

test('an alpha returns slowly, and its fall is worth three of its kin', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Bold', 'warden');
  const alpha = handle.internals.monsters.find((m) => m.alpha === 'Old Grubjaw');
  stageTarget(handle, p, alpha, 1, 0);
  alpha.hp = 5;
  const xp0 = p.renown;
  strike(conn, p);
  await waitFor(() => alpha.deadUntil > Date.now(), 2000);
  assert.ok(alpha.deadUntil - Date.now() > 9 * 60_000, 'ten minutes before Grubjaw troubles the Warrens again');
  const { MONSTER_KINDS } = require('../server');
  assert.equal(p.renown - xp0, Math.round(MONSTER_KINDS[0].xp * 3 * (alpha.xpMul || 1)),
    'an alpha’s standing is its kin’s, tripled, and weighed by its Marches home (item 9)');
  conn.ws.close();
});

test('the chest’s one gear-gift: universal gear is earned, never traded — exclusives ride, the ledger naming them', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Giver', 'wayfarer');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Taker', 'gardener');
  const town = handle.store.allTowns()[0];
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 1.5 });
  Object.assign(b.p, { x: town.chest_x + 0.5, y: town.chest_y + 1.5 });
  // Universal gear refuses the chest: the Longknife stays with its
  // bearer, and the refusal states the rule.
  const knife = handle.store.addGear('vale-longknife', { ownerId: a.p.id });
  a.conn.ws.send(JSON.stringify({ t: 'chestgivegear', id: knife.id }));
  await waitFor(() => notes(a.conn).some((n) => n.includes('earned, never traded')));
  assert.equal(handle.store.getGear(knife.id).owner_id, a.p.id, 'the refused gift never left the pack');
  assert.equal(handle.store.getGear(knife.id).town_id, null);
  // The exception: the Iron Pot — a Gardener's marked treasure in a
  // Wayfarer's pack — may be given, and the ledger names it.
  const pot = handle.store.addGear('the-iron-pot', { ownerId: a.p.id });
  a.conn.ws.send(JSON.stringify({ t: 'chestgivegear', id: pot.id }));
  await waitFor(() => {
    const g = handle.store.getGear(pot.id);
    return g.owner_id === null && g.town_id === town.id;
  });
  assert.ok(notes(a.conn).some((n) => n.includes('Iron Pot')), 'the gift is named in the note');
  b.conn.ws.send(JSON.stringify({ t: 'chesttakegear', id: pot.id }));
  await waitFor(() => handle.store.getGear(pot.id).owner_id === b.p.id);
  const ledger = handle.store.chestLedgerRecent(town.id, 6);
  assert.ok(ledger.some((e) => e.item === 'the-iron-pot' && e.kind === 'gave' && e.player_name === 'Giver'));
  assert.ok(ledger.some((e) => e.item === 'the-iron-pot' && e.kind === 'took' && e.player_name === 'Taker'));
  // In the Gardener's hands the Pot serves fully — it was made for them.
  b.conn.ws.send(JSON.stringify({ t: 'equip', id: pot.id }));
  await waitFor(() => b.p.wDef.id === 'the-iron-pot');
  assert.equal(handle.internals.effAtk(b.p), 6 + 9, 'the Pot at full effect for its own class');
  // And the mark still binds at the pack: the Wayfarer who gave it
  // may take it back out of the chest, but may not bear it.
  b.conn.ws.send(JSON.stringify({ t: 'chestgivegear', id: pot.id }));
  await waitFor(() => handle.store.getGear(pot.id).town_id === town.id);
  a.conn.ws.send(JSON.stringify({ t: 'chesttakegear', id: pot.id }));
  await waitFor(() => handle.store.getGear(pot.id).owner_id === a.p.id);
  a.conn.ws.send(JSON.stringify({ t: 'equip', id: pot.id }));
  await waitFor(() => notes(a.conn).some((n) => n.includes('may not bear')));
  assert.ok(notes(a.conn).some((n) => n.includes('Gardener')), 'the refusal names the mark');
  a.conn.ws.close(); b.conn.ws.close();
});

test('the coppice provides: shafts are cut where the young poles grow', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const { conn, p } = await joinPlayer(handle, base, wsBase, makeCredential(), 'Fletcher', 'wayfarer');
  const node = handle.internals.forageNodes.find((n) => n.type === 'arrow');
  assert.ok(node, 'the Vale grows coppices');
  for (const k of handle.internals.forageReady.keys()) handle.internals.forageReady.set(k, Date.now() + 3_600_000);
  handle.internals.forageReady.set(node.y * 8192 + node.x, 0);
  Object.assign(p, { x: node.x + 0.5, y: node.y + 0.5 });
  p.actCdUntil = 0;
  conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => handle.store.stackCount(p.id, 'arrow') >= 3, 3000);
  assert.ok(notes(conn).some((n) => n.includes('arrow-shafts')));
  await waitFor(() => lastState(conn));
  const s = lastState(conn);
  assert.ok(s.me.sd[3] >= 3, 'the HUD counts arrows with the seeds');
  conn.ws.close();
});

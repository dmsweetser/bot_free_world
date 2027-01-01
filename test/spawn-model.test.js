'use strict';
// The reconciled spawn model (items 9 + 13 + 14, Dec 31, 2026):
// strength grows with distance from home (band scaling), zones
// hold a snitch more beasts than they did, company raises a zone's
// table and hastens returns, kills share their standing with the
// whole fight, and forage rests per hero, never for the world.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { MONSTER_KINDS } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BAND = { town: [0.8, 0.9], commons: [0.8, 0.9], wilds: [1, 1], marches: [1.35, 1.25], '': [1.35, 1.25] };

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

test('the spawn model: band strength, company tables, shared kills, personal forage', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const I = handle.internals;

  // -- Item 9: every body in the world wears its home band's strength.
  assert.ok(I.monsters.length > 40, 'the world is populated');
  for (const m of I.monsters) {
    const spec = MONSTER_KINDS[m.kind];
    const [hpMul] = BAND[I.bandOf(m.home.x, m.home.y)] || BAND.marches;
    const alphaMul = m.alpha ? (m.kind === 3 ? 2 : 3) : 1;
    assert.equal(m.maxHp, Math.max(1, Math.round(spec.hp * hpMul)) * alphaMul,
      `${spec.name} at (${m.home.x},${m.home.y}) wears its band's strength`);
    assert.equal(m.atk, Math.max(1, Math.round(spec.atk * hpMul)), 'its bite matches its band too');
  }
  // The Vale's named zones all stand in the Marches: a Warrens goblin
  // is sturdier than the book goblin (20 -> 27).
  const warrens = I.zones().find((z) => z.name === 'Goblin Warrens');
  const wg = I.monsters.find((m) => m.zone === warrens && m.kind === 0 && !m.alpha);
  assert.equal(wg.maxHp, 27, 'a Marches goblin is a harder thing than a Commons one');

  // -- Item 13: the snitch of density. The Warrens table was 10.
  // -- Item 38 (Daniel, Jan 1, 2027) outranks it: the doubled
  // country diluted every table; the Warrens hold 17 now, matched
  // to their re-seeded ground, and the open country restocked to
  // its old per-mile density and a touch more.
  const zoneBodies = (z, kind) => I.monsters.filter((m) => m.zone === z && m.kind === kind && !m.alpha);
  assert.equal(zoneBodies(warrens, 0).length, 17, 'the Warrens hold seventeen goblins (item 38)');

  // -- Item 14.3 first, while the heroes still stand at the green
  // where the feed can see ripe forage: a bush serves two heroes in
  // one window, then rests — per hero.
  const h1 = await joinPlayer(handle, base, wsBase, makeCredential(), 'Company One');
  const h2 = await joinPlayer(handle, base, wsBase, makeCredential(), 'Company Two');
  await waitFor(() => h1.conn.msgs.some((m) => m.t === 's' && m.fg && m.fg.some((e) => e[3] === 1)), 8000, 'the feed names ripe forage');
  const sMsg = [...h1.conn.msgs].reverse().find((m) => m.t === 's' && m.fg && m.fg.some((e) => e[3] === 1));
  const node = sMsg.fg.find((e) => e[3] === 1);
  const [nx, ny] = node;
  const goods = (p) => p.seeds.sapling + p.seeds.garden + p.seeds.flowers + p.arrows + handle.store.stackCount(p.id, 'berries'); // berries are a pouch good (item 31)
  h1.p.x = nx + 0.5; h1.p.y = ny + 0.5;
  const g1 = goods(h1.p);
  h1.conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => goods(h1.p) > g1, 4000, 'the first hero gathers');
  h2.p.x = nx + 0.5; h2.p.y = ny + 0.5;
  const g2 = goods(h2.p);
  h2.conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => goods(h2.p) > g2, 4000, 'the same bush serves the second hero in the same window');
  const g1b = goods(h1.p);
  h1.conn.ws.send(JSON.stringify({ t: 'act' }));
  await sleep(600);
  assert.equal(goods(h1.p), g1b, 'but for the first hero it now rests — the gather was personal');

  // -- Item 14.1: company raises the table; solitude does not.
  const now = Date.now();
  for (const m of zoneBodies(warrens, 0)) { m.hp = 0; m.deadUntil = now + 600_000; }
  I.ensureZoneMonsters();
  assert.equal(zoneBodies(warrens, 0).filter((m) => m.deadUntil <= Date.now()).length, 0,
    'a quiet zone raises nothing new — the fallen return on their own clocks');
  const zx = warrens.x0 + 5, zy = warrens.y0 + 3; // standing ground inside the Warrens, wherever they lie
  h1.p.x = zx + 0.5; h1.p.y = zy + 0.5; h2.p.x = zx + 1.5; h2.p.y = zy + 1.5;
  I.ensureZoneMonsters();
  const living = zoneBodies(warrens, 0).filter((m) => m.deadUntil <= Date.now()).length;
  assert.ok(living >= 24, `two heroes in the zone raise its table toward 26 (living: ${living})`);

  // -- Item 14.2: a shared kill pays the whole fight, in full.
  const wolf = I.monsters.find((m) => m.kind === 1 && !m.alpha);
  h1.p.x = zx + 0.5; h1.p.y = zy + 0.5; h2.p.x = zx + 2.5; h2.p.y = zy + 0.5; // h2 stands by, within the fight's reach
  wolf.x = zx + 1.5; wolf.y = zy + 0.5; wolf.home = { x: zx + 1, y: zy }; wolf.hp = 1; wolf.deadUntil = 0; wolf.dazedUntil = now + 600_000;
  h1.p.face = { x: 1, y: 0 };
  const xp1 = h1.p.xp, xp2 = h2.p.xp;
  h1.conn.ws.send(JSON.stringify({ t: 'hit' }));
  await waitFor(() => wolf.deadUntil > Date.now(), 4000, 'the wolf falls');
  await sleep(250);
  assert.ok(h1.p.xp > xp1, 'the striker gains');
  assert.ok(h2.p.xp > xp2, 'the bystander in the fight gains in full too — no kill to steal');
  assert.equal(h2.p.xp - xp2, h1.p.xp - xp1, 'the shares are equal and whole');
});

test('strays come home: a beast far from its lair drifts back', async (t) => {
  const { handle } = await startTestServer();
  t.after(() => handle.close());
  const I = handle.internals;
  const warrens = I.zones().find((z) => z.name === 'Goblin Warrens');
  const gob = I.monsters.find((m) => m.zone === warrens && m.kind === 0 && !m.alpha);
  assert.ok(gob, 'a goblin of the Warrens');
  // Set it down thirty tiles from home, in open country, with no
  // quarry anywhere: the unbiased random walk would leave it
  // wandering thereabouts forever; the homeward rule should
  // measurably close the distance within a few seconds.
  gob.x = gob.home.x - 30.5; gob.y = gob.home.y + 0.5;
  gob.wdx = 0; gob.wdy = 0; gob.wanderUntil = Date.now() + 600_000;
  const d0 = Math.hypot(gob.home.x + 0.5 - gob.x, gob.home.y + 0.5 - gob.y);
  await sleep(3000);
  const d1 = Math.hypot(gob.home.x + 0.5 - gob.x, gob.home.y + 0.5 - gob.y);
  assert.ok(d1 < d0 - 1.5, `the stray closed toward home (${d0.toFixed(1)} -> ${d1.toFixed(1)} tiles)`);
});

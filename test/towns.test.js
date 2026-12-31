// The growing world: town generation, the founding trigger, spawn
// rules, community chests, the shared board, and — above all — the
// migration that turns a live Phase A world into Town #1 untouched.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { startTestServer, makeCredential, registerPlayer, tryConnect, waitFor } = require('./helper');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { generateTerrain, generateTownCanvas, FLOOR, PLOT_ANCHORS, TERR_W, TERR_H, TOWN_W, TOWN_H } = require('../server');
// The founding Vale's plot anchors as they stood BEFORE the rebuild,
// captured at load — a founding moves the live PLOT_ANCHORS to the
// new world's ring, and the rebuild test below needs the old ones to
// roll a stored world back to its pre-rebuild shape.
const LEGACY_PLOT_ANCHORS = PLOT_ANCHORS.map(([x, y]) => [x, y]);

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true, name + ' connects');
  await waitFor(() => {
    for (const p of handle.internals.players.values()) if (p.name === name) return true;
    return false;
  });
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}
function act(conn) { conn.ws.send(JSON.stringify({ t: 'act' })); }
function send(conn, obj) { conn.ws.send(JSON.stringify(obj)); }

// A small deterministic rng for generator sweeps.
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

test('every town character yields a valid canvas: 24 plots, a board, a chest on the green', () => {
  const marks = { river: '~', hill: 'H', forest: 'f', lake: '~' };
  for (const ch of ['river', 'hill', 'forest', 'lake']) {
    for (let s = 1; s <= 12; s++) {
      const cv = generateTownCanvas(lcg(s * 977 + ch.length), ch);
      assert.equal(cv.plots.length, 24, `${ch}/${s}: 24 plots`);
      assert.equal(cv.grid[cv.board.y][cv.board.x], 'P', `${ch}/${s}: a board post`);
      assert.ok(FLOOR.has(cv.grid[cv.green.y][cv.green.x]), `${ch}/${s}: the green is walkable`);
      assert.ok(FLOOR.has(cv.grid[cv.chest.y][cv.chest.x]), `${ch}/${s}: the chest stands on walkable ground`);
      for (const pl of cv.plots) {
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 5; dx++)
          assert.equal(cv.grid[pl.y + dy][pl.x + dx], 'p', `${ch}/${s}: plot tiles are tilled soil`);
      }
      const flat = cv.grid.map((r) => r.join('')).join('');
      assert.ok(flat.includes(marks[ch]), `${ch}/${s}: the town wears its character (${marks[ch]})`);
      if (ch === 'river')
        assert.ok(flat.includes('='), `${ch}/${s}: the street bridges the river`);
    }
  }
});

test('a founded town follows the Vale’s grammar, and the road reaches it', async (t) => {
  const { handle } = await startTestServer();
  t.after(() => handle.close());
  const town = handle.internals.foundTown(null);
  assert.ok(town, 'a town was founded');
  assert.equal(town.name, "Miller's Hollow");
  const { world, tileAt, plotIdAt } = handle.internals;
  assert.equal(world.towns.length, 2);
  const t2plots = world.plots.filter((pl) => pl.town_id === 2);
  assert.equal(t2plots.length, 24, 'the new town rings 24 plots');
  for (const pl of t2plots) assert.equal(tileAt(pl.x + 2, pl.y + 1), 'p');
  assert.equal(tileAt(town.board_x, town.board_y), 'P', 'a board post stands in the new town');
  assert.ok(Math.abs(town.chest_x - town.cx) <= 3 && Math.abs(town.chest_y - town.cy) <= 3,
    'the chest stands on the green');
  // BFS from the Vale green over walkable tiles reaches the new green.
  const vale = world.towns[0];
  const seen = new Set([vale.cx + ',' + vale.cy]);
  const q = [[vale.cx, vale.cy]];
  while (q.length) {
    const [x, y] = q.pop();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (!seen.has(k) && FLOOR.has(tileAt(nx, ny))) { seen.add(k); q.push([nx, ny]); }
    }
  }
  assert.ok(seen.has(town.cx + ',' + town.cy), 'the new town’s green is reachable on foot from the Vale');
  // Safe rings: no monster home crowds a green, none stands on a plot.
  for (const m of handle.internals.monsters) {
    for (const tt of world.towns) {
      const d = Math.max(Math.abs(m.home.x - tt.cx), Math.abs(m.home.y - tt.cy));
      assert.ok(d > 6, `a monster home respects ${tt.name}’s safe ring (d=${d})`);
    }
    assert.equal(plotIdAt(m.home.x, m.home.y), -1, 'no monster home on a plot');
  }
  const newNotables = world.notables.filter((n) => n.town_id === town.id);
  assert.ok(newNotables.length >= 1, 'the new lands hold at least one notable');
  for (const n of newNotables) assert.ok(n.x >= town.tox, 'notables seed in the new lands');
});

test('what is generated is permanent: a restart changes nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-towns-'));
  const db = path.join(dir, 'world.db');
  const s1 = await startTestServer({ dbPath: db });
  const town = s1.handle.internals.foundTown(null);
  const grid1 = s1.handle.internals.terrain.str;
  const w1 = s1.handle.internals.world.w;
  const plots1 = JSON.stringify(s1.handle.internals.world.plots);
  const notables1 = JSON.stringify(s1.handle.internals.world.notables);
  await s1.handle.close();
  const s2 = await startTestServer({ dbPath: db });
  t.after(() => s2.handle.close());
  assert.equal(s2.handle.internals.terrain.str, grid1, 'the composed world is byte-identical after a restart');
  assert.equal(s2.handle.internals.world.w, w1);
  assert.equal(JSON.stringify(s2.handle.internals.world.plots), plots1);
  assert.equal(JSON.stringify(s2.handle.internals.world.notables), notables1);
  assert.deepEqual(s2.handle.internals.world.towns.map((x) => x.name), ['The Vale', town.name]);
});

test('the trigger: a newcomer who finds no land founds a town and wakes in it', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  // A witness settles in first, while the Vale still has land.
  const witness = await joinPlayer(handle, base, wsBase, makeCredential(), 'Witness');
  // Then the Vale fills: 24 souls claim its 24 plots.
  for (let i = 0; i < 24; i++) {
    const filler = handle.store.createPlayer('Filler' + i, 100, 'wayfarer');
    handle.store.claimPlot(i, filler.id);
  }
  // The newcomer registers through the real ceremony.
  const { ticket } = await registerPlayer(base, makeCredential(), 'Newcomer', 'gardener');
  assert.equal(handle.internals.world.towns.length, 2, 'exactly one new town was founded');
  const town2 = handle.internals.world.towns[1];
  assert.equal(town2.name, "Miller's Hollow");
  await waitFor(
    () => witness.conn.msgs.some((m) => m.t === 'note' && m.text.includes("Miller's Hollow")),
    4000
  );
  // …and the newcomer wakes on the new town's green.
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((q) => q.name === 'Newcomer'));
  const p = [...handle.internals.players.values()].find((q) => q.name === 'Newcomer');
  assert.ok(Math.abs(p.x - (town2.cx + 0.5)) <= 4 && Math.abs(p.y - (town2.cy + 0.5)) <= 4,
    `newcomer spawned in the newest town (at ${p.x},${p.y}, green ${town2.cx},${town2.cy})`);
  const w = conn.msgs.find((m) => m.t === 'w');
  assert.equal(w.mw, handle.internals.world.w, 'the welcome carries the grown world');
  assert.equal(w.pl.length, 48, 'the welcome carries both towns’ plots');
  // A second newcomer, with land free in the new town, founds nothing.
  const r2 = await registerPlayer(base, makeCredential(), 'Second', 'warden');
  assert.equal(handle.internals.world.towns.length, 2, 'no second town while plots remain');
  const conn2 = await tryConnect(wsBase, r2.ticket);
  assert.equal(conn2.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((q) => q.name === 'Second'));
  const p2 = [...handle.internals.players.values()].find((q) => q.name === 'Second');
  assert.ok(Math.abs(p2.x - (town2.cx + 0.5)) <= 4, 'the second newcomer also wakes in the newest town');
  witness.conn.ws.close(); conn.ws.close(); conn2.ws.close();
});

test('the community chest: give, take, ledger, the daily cap, and no overdraw', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  handle.internals.foundTown(null); // a second town, for the isolation check
  const vale = handle.internals.world.towns[0];
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Giver', 'gardener');
  // Stock the giver's pouch by the store (earning is covered elsewhere).
  handle.store.addSeed(a.p.id, 'garden', 3);
  handle.store.gatherAcorn(a.p.id); handle.store.gatherAcorn(a.p.id);
  a.p.seeds = handle.store.seedsOf(a.p.id);
  a.p.pouch = handle.store.pouchAcorns(a.p.id);
  Object.assign(a.p, { x: vale.chest_x + 0.5, y: vale.chest_y + 1.5 });
  const renown0 = handle.store.getPlayer(a.p.id).renown;

  act(a.conn);
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'chest'));
  const opened = [...a.conn.msgs].reverse().find((m) => m.t === 'chest');
  assert.equal(opened.town, 'The Vale');
  assert.deepEqual(opened.items, { sapling: 0, garden: 0, flowers: 0, acorn: 0, berries: 0, blooms: 0, herbs: 0, honeycomb: 0 });

  send(a.conn, { t: 'chestgive', item: 'garden' });
  send(a.conn, { t: 'chestgive', item: 'garden' });
  send(a.conn, { t: 'chestgive', item: 'acorn' });
  await waitFor(() => handle.store.chestCount(1, 'garden') === 2);
  assert.equal(handle.store.chestCount(1, 'acorn'), 1);
  assert.equal(handle.store.seedsOf(a.p.id).garden, 1, 'given seeds left the pouch');
  assert.equal(handle.store.pouchAcorns(a.p.id), 1, 'the given acorn left the pouch');
  assert.equal(handle.store.getPlayer(a.p.id).renown, renown0 + 6, 'three gifts, two standing each');
  const ledger = handle.store.chestLedgerRecent(1, 8);
  assert.equal(ledger.length, 3);
  assert.ok(ledger.every((l) => l.player_name === 'Giver' && l.kind === 'gave'), 'the ledger names the giver');

  send(a.conn, { t: 'chesttake', item: 'garden' });
  await waitFor(() => handle.store.chestCount(1, 'garden') === 1);
  assert.equal(handle.store.seedsOf(a.p.id).garden, 2, 'a taken seed lands in the pouch');
  send(a.conn, { t: 'chesttake', item: 'garden' });
  await waitFor(() => handle.store.chestCount(1, 'garden') === 0);
  send(a.conn, { t: 'chesttake', item: 'garden' }); // the chest is empty now
  await sleep(300);
  assert.equal(handle.store.seedsOf(a.p.id).garden, 3, 'no overdraw: an empty chest gives nothing');
  assert.equal(handle.store.chestCount(1, 'garden'), 0);

  // The standing cap: five gifts in a day is the ceiling.
  send(a.conn, { t: 'chestgive', item: 'garden' });
  send(a.conn, { t: 'chestgive', item: 'garden' });
  await waitFor(() => handle.store.chestCount(1, 'garden') === 2);
  assert.equal(handle.store.chestStandingToday(a.p.id, new Date().toISOString().slice(0, 10)), 10,
    'the day’s chest standing is capped at 10');
  handle.store.addSeed(a.p.id, 'garden', 2);
  a.p.seeds = handle.store.seedsOf(a.p.id);
  const renownAtCap = handle.store.getPlayer(a.p.id).renown;
  send(a.conn, { t: 'chestgive', item: 'garden' });
  await waitFor(() => handle.store.chestCount(1, 'garden') === 3);
  assert.equal(handle.store.getPlayer(a.p.id).renown, renownAtCap, 'past the cap, gifts earn no more standing today');

  // Per-town isolation: the other town's chest never moved.
  assert.deepEqual(handle.store.chestContents(2), { sapling: 0, garden: 0, flowers: 0, acorn: 0, berries: 0, blooms: 0, herbs: 0, honeycomb: 0 });
  a.conn.ws.close();
});

test('one shared board: town 2’s post opens the same board as the Vale’s', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  handle.internals.foundTown(null);
  const town2 = handle.internals.world.towns[1];
  // A live notice exists (the pipeline is covered elsewhere; the
  // store path stands in for payment having landed).
  const sponsor = handle.store.createPlayer('Sponsor', 10, 'wayfarer');
  const ad = handle.store.addAd(sponsor.id, 'Sponsor', null, 'Fresh pies at the green, Saturdays', Date.now());
  handle.store.adPaid(ad.id, Date.now(), Date.now() + 7 * 24 * 3600_000);
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Reader');
  Object.assign(a.p, { x: town2.board_x + 0.5, y: town2.board_y + 1.5 });
  send(a.conn, { t: 'board' });
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'board'));
  const board = [...a.conn.msgs].reverse().find((m) => m.t === 'board');
  assert.equal(board.ads.length, 1);
  assert.equal(board.ads[0].text, 'Fresh pies at the green, Saturdays');
  a.conn.ws.close();
});

test('a notable keeps a cache for whoever finds it — once per soul', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  handle.internals.foundTown(null);
  const nb = handle.internals.world.notables[0];
  assert.ok(nb, 'the new lands hold a notable');
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Finder');
  Object.assign(a.p, { x: nb.x + 0.5, y: nb.y + 1.5 });
  act(a.conn);
  await waitFor(() => {
    const s = handle.store.seedsOf(a.p.id);
    return s.sapling + s.garden + s.flowers >= 2;
  });
  assert.equal(handle.store.pouchAcorns(a.p.id), 1, 'the cache held a golden acorn');
  const seedsAfterFirst = handle.store.seedsOf(a.p.id);
  act(a.conn); // read the plaque again: the loose stone is empty now
  await sleep(400);
  assert.deepEqual(handle.store.seedsOf(a.p.id), seedsAfterFirst, 'no second cache for the same soul');
  assert.equal(handle.store.pouchAcorns(a.p.id), 1);
  a.conn.ws.close();
});

// The Phase A schema, exactly as commit 98abc2d created it — no
// acorn_pouch, no spawned, none of the Phase B tables.
const PHASE_A_DDL = `
  CREATE TABLE players (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, color INTEGER NOT NULL,
    class TEXT NOT NULL DEFAULT 'wayfarer', level INTEGER NOT NULL DEFAULT 1,
    xp INTEGER NOT NULL DEFAULT 0, renown INTEGER NOT NULL DEFAULT 0,
    weapon_tier INTEGER NOT NULL DEFAULT 0, armor_tier INTEGER NOT NULL DEFAULT 0,
    acorns INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE credentials (
    id TEXT PRIMARY KEY, player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    jwk TEXT NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE homesteads (
    plot_id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
    home_name TEXT NOT NULL DEFAULT '', claimed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE plantings (
    id INTEGER PRIMARY KEY, plot_id INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL,
    type TEXT NOT NULL, planted_at INTEGER NOT NULL, water_bonus_ms INTEGER NOT NULL DEFAULT 0,
    last_watered_at INTEGER NOT NULL DEFAULT 0, UNIQUE (x, y)
  );
  CREATE TABLE projects (
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, progress INTEGER NOT NULL DEFAULT 0,
    goal INTEGER NOT NULL, done_at INTEGER
  );
  CREATE TABLE project_contributors (
    project_id INTEGER NOT NULL, player_id INTEGER NOT NULL, trips INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (project_id, player_id)
  );
  CREATE TABLE inventory (
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    item TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (player_id, item)
  );
  CREATE TABLE ad_submissions (
    id INTEGER PRIMARY KEY, player_id INTEGER NOT NULL, player_name TEXT NOT NULL,
    text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', submitted_at INTEGER NOT NULL,
    decided_at INTEGER, run_until INTEGER
  );
`;

test('migration: a Phase A world becomes Town #1, and its people are untouched', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-mig-'));
  const dbPath = path.join(dir, 'prod.db');
  const raw = new Database(dbPath);
  raw.exec(PHASE_A_DDL);
  raw.prepare("INSERT INTO players (id, name, color, class, level, xp, renown, weapon_tier, armor_tier, acorns) VALUES (1, 'Daniel', 128, 'gardener', 3, 12, 340, 1, 0, 7)").run();
  raw.prepare("INSERT INTO homesteads (plot_id, owner_id, home_name) VALUES (5, 1, 'Sweetser Hollow')").run();
  raw.prepare("INSERT INTO plantings (plot_id, x, y, type, planted_at) VALUES (5, 26, 10, 'garden', 1760000000000)").run();
  raw.prepare("INSERT INTO inventory (player_id, item, qty) VALUES (1, 'garden', 2), (1, 'sapling', 1)").run();
  raw.prepare("INSERT INTO projects (id, key, progress, goal, done_at) VALUES (1, 'barn', 30, 30, 1760000000000)").run();
  raw.prepare("INSERT INTO project_contributors (project_id, player_id, trips) VALUES (1, 1, 9)").run();
  raw.close();

  const { handle } = await startTestServer({ dbPath });
  t.after(() => handle.close());
  const row = handle.store.getPlayer(1);
  assert.equal(row.name, 'Daniel');
  assert.equal(row.renown, 340, 'standing intact');
  assert.equal(row.acorns, 7, 'lifetime acorns intact');
  assert.equal(row.acorn_pouch, 7, 'the pouch opens holding everything he had gathered');
  assert.equal(row.spawned, 1, 'a pre-existing soul is not a newcomer');
  const hs = handle.store.homesteadByOwner(1);
  assert.equal(hs.plot_id, 5);
  assert.equal(hs.home_name, 'Sweetser Hollow');
  assert.equal(handle.store.plantingsByPlot(5).length, 1, 'his planting stands');
  assert.deepEqual(handle.store.seedsOf(1), { sapling: 1, garden: 2, flowers: 0 }, 'his seed pouch is intact');

  // The world under those people is founded fresh on the rebuilt
  // pattern (this fixture stored no world at all): the condensed
  // Vale in its own belted country. The people predate it and are
  // untouched by its founding — the homestead keeps its plot id,
  // the planting its row.
  assert.equal(handle.internals.terrain.str.length, TERR_W * TERR_H, 'the founding terrain is the rebuilt Vale’s country');
  assert.equal(handle.internals.world.towns.length, 1);
  const vale = handle.internals.world.towns[0];
  assert.equal(vale.name, 'The Vale');
  assert.equal(vale.tw, TERR_W); assert.equal(vale.th, TERR_H);
  assert.equal(vale.w, TOWN_W); assert.equal(vale.h, TOWN_H);
  assert.deepEqual(
    handle.internals.world.plots.map((p) => [p.x, p.y]),
    PLOT_ANCHORS.map((a) => [a[0], a[1]]),
    'the Vale’s plots are the founded ring'
  );
  // The old barn data is kept, and its plaque still names the builder.
  const proj = handle.store.project('barn', 30);
  assert.equal(proj.done_at, 1760000000000, 'the barn record survives, unsurfaced');
  assert.equal(handle.store.contributors(proj.id)[0].name, 'Daniel');
});

// ---------------------------------------------------------------------------
// The rebuild (Dec 31, 2026): a stored pre-rebuild world is remade on
// the new pattern exactly once, and its heroes carry over whole.
// ---------------------------------------------------------------------------

test('rebuild: a pre-rebuild world is remade on the new pattern, and its hero carries over whole', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-rebuild-'));
  const dbPath = path.join(dir, 'prod.db');
  // Found a world with the current code first (so the schema is the
  // live one), then roll its stored shape back to the pre-rebuild
  // Vale by hand — the exact state the production database is in on
  // rebuild day: the old 64×64 grid, the old town row, the old plot
  // anchors, the garden law already arrived, no vale_v2 mark.
  const s0 = await startTestServer({ dbPath });
  await s0.handle.close();
  const raw = new Database(dbPath);
  const g = generateTerrain().grid;
  for (let y = 24; y <= 26; y++) for (let x = 33; x <= 36; x++) g[y][x] = 'n'; // his barn was raised
  const oldStr = g.map((r) => r.join('')).join('');
  raw.exec('DELETE FROM plots; DELETE FROM notables; DELETE FROM towns; DELETE FROM world_meta;');
  const setMeta = raw.prepare('INSERT INTO world_meta (key, value) VALUES (?, ?)');
  setMeta.run('grid', oldStr); setMeta.run('w', '64'); setMeta.run('h', '64'); setMeta.run('garden_v2', '1');
  raw.prepare(`INSERT INTO towns (id, name, cx, cy, ox, oy, w, h, character, seed, chest_x, chest_y, board_x, board_y, road_x, road_y, created_at, created_for, tox, toy, tw, th)
    VALUES (1, 'The Vale', 28, 30, 0, 0, 64, 64, 'vale', 20261230, 26, 28, 30, 27, 52, 30, 1760000000000, NULL, 0, 0, 64, 64)`).run();
  LEGACY_PLOT_ANCHORS.forEach(([x, y], i) => raw.prepare('INSERT INTO plots (plot_id, town_id, x, y) VALUES (?, 1, ?, ?)').run(i, x, y));
  // The hero as production holds him: L2 Gardener, his boon, his
  // gear, his pouch, his plot and its two plantings, one wild
  // sapling in the old country, a remembered map, a standing-place.
  raw.prepare(`INSERT INTO players (id, name, color, class, level, xp, renown, weapon_tier, armor_tier, acorns, acorn_pouch, spawned, boons, weapon_item, armor_item, last_x, last_y)
    VALUES (1, 'Daniel', 128, 'gardener', 2, 60, 100, 0, 0, 1, 1, 1, '["green-fingers"]', 1, 2, 28.54, 32.40)`).run();
  raw.prepare("INSERT INTO gear_items (id, def, owner_id, town_id) VALUES (1, 'hedge-knife', 1, NULL), (2, 'cloth-coat', 1, NULL)").run();
  raw.prepare("INSERT INTO homesteads (plot_id, owner_id, home_name) VALUES (15, 1, '')").run();
  raw.prepare(`INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at)
    VALUES (15, 27, 37, 'sapling', 1798744319019, 0, 1798744322270, 1, 1, 3251, 1798744322270, 1798830722270, 1798744319019)`).run();
  raw.prepare(`INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at)
    VALUES (15, 28, 37, 'garden', 1798744594262, 0, 1798744595510, 1, 1, 1248, 1798744595510, 1798830995510, 1798744594262)`).run();
  raw.prepare(`INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at)
    VALUES (-1, 32, 43, 'sapling', 1798745583411, 0, 0, 1, 1, 0, 1798745583411, 1798749183411, 1798745583411)`).run();
  raw.prepare("INSERT INTO inventory (player_id, item, qty) VALUES (1, 'flowers', 1), (1, 'arrow', 8), (1, 'garden', 7), (1, 'sapling', 0)").run();
  raw.prepare("INSERT INTO seen_tiles (player_id, town_id, bits) VALUES (1, 1, X'FF')").run();
  raw.close();

  const { handle } = await startTestServer({ dbPath });
  t.after(() => handle.close());
  // The world is the new pattern now.
  const vale = handle.internals.world.towns[0];
  assert.equal(vale.tw, TERR_W); assert.equal(vale.th, TERR_H);
  assert.equal(vale.w, TOWN_W); assert.equal(vale.h, TOWN_H);
  assert.equal(handle.internals.terrain.str.length, TERR_W * TERR_H);
  assert.equal(handle.store.worldMeta('vale_v2'), '1', 'the rebuild is marked done');
  // The hero is whole — every field that must not change.
  const row = handle.store.getPlayer(1);
  assert.equal(row.name, 'Daniel');
  assert.equal(row.class, 'gardener');
  assert.equal(row.level, 2); assert.equal(row.xp, 60); assert.equal(row.renown, 100);
  assert.deepEqual(JSON.parse(row.boons), ['green-fingers']);
  assert.equal(row.acorn_pouch, 1); assert.equal(row.acorns, 1);
  assert.equal(row.weapon_item, 1); assert.equal(row.armor_item, 2);
  assert.deepEqual(handle.store.gearOf(1).map((i) => i.def), ['hedge-knife', 'cloth-coat']);
  // By design: the standing-place pointed into the old country and
  // is cleared; the remembered map is wiped — fresh dark.
  assert.equal(row.last_x, null); assert.equal(row.last_y, null);
  assert.equal(handle.store.seenOf(1).length, 0, 'fresh dark over new country');
  // Re-homed on the first new plot; plantings re-set at the same
  // squares within the plot, kinds and keeping intact.
  const hs = handle.store.homesteadByOwner(1);
  assert.equal(hs.plot_id, 0, 'the first owner takes the first new plot');
  const anchor = handle.internals.world.plots[0];
  const rows = handle.store.plantingsByPlot(0);
  assert.equal(rows.length, 2, 'both plot plantings were re-set');
  const byType = Object.fromEntries(rows.map((r) => [r.type, r]));
  assert.equal(byType.sapling.x, anchor.x + 1); assert.equal(byType.sapling.y, anchor.y + 1);
  assert.equal(byType.garden.x, anchor.x + 2); assert.equal(byType.garden.y, anchor.y + 1);
  assert.equal(byType.sapling.growth_ms, 3251, 'growth kept');
  assert.equal(byType.sapling.water_until, 1798830722270, 'the drink kept');
  assert.equal(byType.garden.growth_ms, 1248);
  // The wild sapling's ground is gone; its seed came home.
  assert.deepEqual(handle.store.seedsOf(1), { sapling: 1, garden: 7, flowers: 1 }, 'the wild seed returned to the pouch');
  assert.equal(handle.store.stackCount(1, 'arrow'), 8, 'arrows untouched');
});

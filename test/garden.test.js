'use strict';
// The garden round (Dec 31, 2026): Levitical territories — every new
// town founded with its whole country, belted Commons / Wilds /
// Marches — grid gardens with a water state (growth pauses when dry,
// never dies), elbow room and brightening shown in the state feed,
// produce for giving, wild planting with breathing room, a level
// measure, release, and held light — and the author's plantings
// view. All on local instances, as always.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const {
  makeCredential, buildAssertion, post, registerPlayer,
  tryConnect, waitFor, startTestServer,
} = require('./helper');
const { b64uEncode, b64uDecode } = require('../lib/b64u');
const { PLOT_ANCHORS, FLOOR, TERR_W, TERR_H, wildCapFor, VALE_ZONES, COMMONS_D } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));
const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);
const plotTile = (i, dx, dy) => ({ x: PLOT_ANCHORS[i][0] + dx, y: PLOT_ANCHORS[i][1] + dy });
const latestState = (conn) => [...conn.msgs].reverse().find((m) => m.t === 's');

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true, name + ' connects');
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

// The runtime hero carries a snapshot of the pouch; the store is
// the ledger. Handing a hero seeds in a test means writing both.
function giveSeeds(handle, p, type, n) {
  handle.store.addSeed(p.id, type, n);
  p.seeds[type] = (p.seeds[type] || 0) + n;
}

async function authorLogin(base, cred) {
  const start = await post(base, '/auth/author/start', { credId: b64uEncode(cred.credId) });
  if (start.status !== 200) return { status: start.status };
  const challenge = b64uDecode(start.json.publicKey.challenge);
  const a = buildAssertion(cred, { challenge });
  const fin = await post(base, '/auth/author/finish', {
    session: start.json.session,
    response: {
      id: b64uEncode(cred.credId),
      authenticatorData: b64uEncode(a.authenticatorData),
      clientDataJSON: b64uEncode(a.clientDataJSON),
      signature: b64uEncode(a.signature),
    },
  });
  return { status: fin.status, token: fin.json?.token };
}

// ---------------------------------------------------------------------------
// Territories
// ---------------------------------------------------------------------------

test('territory: a founding appends a whole country — 158×162, banded, the Vale untouched', async (t) => {
  const { handle } = await startTestServer();
  t.after(() => handle.close());
  const { world, tileAt } = handle.internals;
  const vale = world.towns[0];
  const valeRow = (str, w, y) => str.slice(y * w, y * w + TERR_W);
  const before = [];
  for (let y = 0; y < TERR_H; y++) before.push(valeRow(handle.internals.terrain.str, TERR_W, y));
  const zonesBefore = handle.internals.zones().length;
  const valeZonesBefore = handle.internals.zones().slice(0, zonesBefore).map((z) => [z.name, z.x0, z.y0, z.x1, z.y1]);
  const valePlotsBefore = world.plots.filter((pl) => pl.town_id === 1).map((pl) => [pl.x, pl.y]);

  const town = handle.internals.foundTown(null);
  assert.ok(town, 'a town was founded');
  assert.equal(TERR_W, 158); assert.equal(TERR_H, 162);
  assert.equal(town.tox, TERR_W, 'the new country begins where the Vale ends');
  assert.equal(town.toy, 0);
  assert.equal(town.tw, TERR_W); assert.equal(town.th, TERR_H);
  assert.equal(town.ox, TERR_W + 62, 'the canvas sits at the heart of its country');
  assert.equal(town.oy, 62);
  assert.equal(world.w, 2 * TERR_W); assert.equal(world.h, TERR_H);

  // The Vale does not change: its country is never re-measured or
  // re-rolled. The one sanctioned touch is the road itself, which
  // the design has always carved from the Vale's road-end eastward,
  // crossing both countries — so every tile that differs must be
  // road surface ('d' or '='), on the road's own eastward path, and
  // nothing else in the Vale may move at all.
  let roadTiles = 0;
  for (let y = 0; y < TERR_H; y++) for (let x = 0; x < TERR_W; x++) {
    const b = before[y][x], a = handle.internals.terrain.str[y * world.w + x];
    if (a === b) continue;
    assert.ok(a === 'd' || a === '=', `Vale tile ${x},${y} changed ${b}→${a}: only road paving is sanctioned`);
    assert.ok(x >= vale.road_x, `Vale tile ${x},${y}: the road runs east from its road-end, never west into the Vale`);
    roadTiles++;
  }
  assert.ok(roadTiles > 0, 'the road does cross out of the Vale');
  assert.deepEqual(
    handle.internals.zones().slice(0, zonesBefore).map((z) => [z.name, z.x0, z.y0, z.x1, z.y1]),
    valeZonesBefore,
    'the Vale’s zones stand exactly as founded'
  );
  assert.deepEqual(
    world.plots.filter((pl) => pl.town_id === 1).map((pl) => [pl.x, pl.y]),
    valePlotsBefore,
    'the Vale’s plots stand exactly as founded'
  );

  // Every coordinate knows its home town; the bands sort by distance.
  const { homeTownAt, bandOf, bandDistToCanvas } = handle.internals;
  assert.equal(homeTownAt(10, 10).name, 'The Vale');
  assert.equal(homeTownAt(200, 70).id, town.id);
  assert.equal(homeTownAt(2 * TERR_W - 1, TERR_H - 1).id, town.id);
  assert.equal(bandOf(town.cx, town.cy), 'town');
  assert.equal(bandOf(town.ox - 10, 70), 'commons', '10 tiles out from the canvas: the Commons');
  assert.equal(bandOf(town.ox - 30, 70), 'wilds', '30 tiles out: the Wilds');
  assert.equal(bandOf(town.ox - 50, 70), 'marches', '50 tiles out: the Marches');

  // The town's zones lair ONLY in its Marches — every tile of them.
  const zones = handle.internals.zones();
  assert.equal(zones.length, zonesBefore + 2, 'two new zones');
  for (const z of zones.slice(zonesBefore)) {
    for (let y = z.y0; y <= z.y1; y++) for (let x = z.x0; x <= z.x1; x++)
      assert.ok(bandDistToCanvas(town, x, y) >= 43, `zone tile ${x},${y} stands in the Marches`);
  }
  // Notables keep to the Commons. (The bound is the server's own
  // COMMONS_D: when the country doubled, the Commons widened to
  // 21 and this test's hard-coded 15 went stale — it then failed
  // whenever a notable honestly landed at 16–21, a flake that
  // hid in the family for a day. The generator and the test now
  // read the same number.)
  const townNotables = world.notables.filter((n) => n.town_id === town.id);
  assert.ok(townNotables.length >= 1, 'the new country holds a notable');
  for (const n of townNotables) {
    const d = bandDistToCanvas(town, n.x, n.y);
    assert.ok(d >= 2 && d <= COMMONS_D, `notable at band distance ${d} — the Commons`);
  }
  // The road still joins green to green across both countries.
  const seen = new Set([vale.cx + ',' + vale.cy]);
  const q = [[vale.cx, vale.cy]];
  while (q.length) {
    const [x, y] = q.pop();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (!seen.has(k) && FLOOR.has(tileAt(nx, ny))) { seen.add(k); q.push([nx, ny]); }
    }
  }
  assert.ok(seen.has(town.cx + ',' + town.cy), 'the new green is reachable on foot from the Vale');

  // No bad guys in town (Daniel's addendum): after the founding's
  // own top-up, no monster's home — lair or wanderer — stands in
  // the new town's canvas or its Commons. Lairs keep to the
  // Marches; wanderers to the Wilds and Marches.
  const camped = handle.internals.monsters.filter((m) => homeTownAt(m.home.x, m.home.y)?.id === town.id);
  assert.ok(camped.length >= 5, `the new country is stocked (${camped.length} homes) — the check has teeth`);
  for (const m of camped) {
    const inCanvas = m.home.x >= town.ox && m.home.x < town.ox + town.w
      && m.home.y >= town.oy && m.home.y < town.oy + town.h;
    assert.equal(inCanvas, false, `a ${m.kind} home at ${m.home.x},${m.home.y} stands inside the town canvas`);
    assert.ok(bandDistToCanvas(town, m.home.x, m.home.y) > COMMONS_D,
      `a monster home at ${m.home.x},${m.home.y} stands in the Commons — wanderers belong to the Wilds and Marches`);
  }

  // A third founding appends east again. Town two's country is
  // likewise left as founded — again, the road's own paving from
  // its road-end eastward is the only sanctioned touch.
  const mid = handle.internals.terrain.str;
  const town3 = handle.internals.foundTown(null);
  assert.equal(town3.tox, 2 * TERR_W);
  assert.equal(world.w, 3 * TERR_W);
  for (let y = 0; y < TERR_H; y++) for (let x = TERR_W; x < 2 * TERR_W; x++) {
    const b = mid[y * 2 * TERR_W + x], a = handle.internals.terrain.str[y * 3 * TERR_W + x];
    if (a === b) continue;
    assert.ok(a === 'd' || a === '=', `town two tile ${x},${y} changed ${b}→${a}: only road paving is sanctioned`);
    assert.ok(x >= town.road_x, `town two tile ${x},${y}: the road runs east from its road-end`);
  }
  assert.equal(
    handle.internals.terrain.str[town.cy * 3 * TERR_W + town.cx], mid[town.cy * 2 * TERR_W + town.cx],
    'town two’s green stands'
  );
  for (const pl of world.plots.filter((p) => p.town_id === 2))
    assert.equal(tileAt(pl.x + 2, pl.y + 1), 'p', 'town two’s plots stand');
});

// ---------------------------------------------------------------------------
// The garden_v2 migration
// ---------------------------------------------------------------------------

test('migration: plantings from before the garden law settle in place, ground and growth kept', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-garden-'));
  const db = path.join(dir, 'world.db');
  const s1 = await startTestServer({ dbPath: db });
  const st = s1.handle.store;
  const hero = st.createPlayer('Migrant', 100, 'gardener');
  st.claimPlot(15, hero.id);
  const spot = plotTile(15, 1, 1);
  const plantedAt = Date.now() - 100 * 3600_000; // 100 hours ago, under the old law
  const pl = st.addPlanting(15, spot.x, spot.y, 'garden', plantedAt);
  await s1.handle.close();
  // Roll the row back to its pre-law shape: none of the new keeping.
  const raw = new Database(db);
  raw.prepare('UPDATE plantings SET growth_ms = 0, anchor_at = 0, water_until = 0, last_yield_at = 0, planter_id = NULL, home_town_id = NULL WHERE id = ?').run(pl.id);
  raw.prepare("DELETE FROM world_meta WHERE key = 'garden_v2'").run();
  raw.close();

  const s2 = await startTestServer({ dbPath: db });
  t.after(() => s2.handle.close());
  const row = s2.handle.store.plantingById(pl.id);
  assert.equal(row.x, spot.x); assert.equal(row.y, spot.y, 'the planting kept its ground');
  assert.equal(s2.handle.internals.stageOf(row, Date.now()), 2, 'its old-law growth is honored — it stands grown');
  assert.equal(row.planter_id, hero.id, 'the plot owner is recorded as its planter');
  assert.equal(row.home_town_id, 1, 'its home town is the Vale');
  assert.ok(row.water_until > Date.now(), 'it wakes with a fresh drink, not a punishment');
});

// ---------------------------------------------------------------------------
// Water, in two sizes
// ---------------------------------------------------------------------------

test('water in two sizes: a deep drink by hand, a shorter drink for the whole garden', async (t) => {
  const { handle, base, wsBase } = await startTestServer({
    growMs: 1000, plantWaterMs: 600, waterSpanMs: 5000, waterAllSpanMs: 2500,
  });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ada');
  Object.assign(a.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  giveSeeds(handle, a.p, 'garden', 3);
  const A = plotTile(0, 0, 0), B = plotTile(0, 1, 0);
  // Planting is chosen in the garden sheet (item 27): squares 0 and 1.
  send(a.conn, { t: 'gplant', i: 0, seed: 'garden' });
  await waitFor(() => handle.store.plantingAt(A.x, A.y));
  send(a.conn, { t: 'gplant', i: 1, seed: 'garden' });
  await waitFor(() => handle.store.plantingAt(B.x, B.y));

  // A deep drink for square A alone — the sheet's water-one deed.
  send(a.conn, { t: 'gwater', i: 0 });
  await waitFor(() => handle.store.plantingAt(A.x, A.y).water_until > Date.now() + 4000);
  const deepA = handle.store.plantingAt(A.x, A.y).water_until;

  // The whole garden at once: B drinks the shorter drink; A's deep
  // drink is not shortened by it.
  send(a.conn, { t: 'gwaterall' });
  await waitFor(() => handle.store.plantingAt(B.x, B.y).water_until > Date.now() + 1500);
  const rowB = handle.store.plantingAt(B.x, B.y);
  assert.ok(rowB.water_until - Date.now() <= 2500, 'the whole-garden drink is the shorter one');
  assert.ok(handle.store.plantingAt(A.x, A.y).water_until >= deepA - 50, 'a deep drink is never cut short');
  assert.ok(deepA - rowB.water_until > 1500, 'the two sizes are truly two sizes');

  // Dry means paused, never dead: past the end of its drink the
  // planting gathers nothing more — and is still simply there.
  const rowA = handle.store.plantingAt(A.x, A.y);
  const { effGrowthOf } = handle.internals;
  assert.equal(effGrowthOf(rowA, rowA.water_until + 86_400_000), effGrowthOf(rowA, rowA.water_until));
  assert.ok(handle.store.plantingAt(A.x, A.y), 'a dry planting is a waiting planting, not a dead one');
  a.conn.ws.close();
});

// ---------------------------------------------------------------------------
// Well-ordered, shown not scored
// ---------------------------------------------------------------------------

test('order is shown, never scored: elbow room makes a tree great; flowers brighten a row', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ growMs: 1000 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ada');
  Object.assign(a.p, { x: PLOT_ANCHORS[1][0] + 2.5, y: PLOT_ANCHORS[1][1] + 1.5 });
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  const st = handle.store;
  const now = Date.now();
  const grown = (plotId, x, y, type) => {
    const row = st.addPlanting(plotId, x, y, type, now - 10_000);
    st.setPlantingGarden(row.id, {
      planterId: a.p.id, homeTownId: 1, growthMs: 2000,
      anchorAt: now, waterUntil: now + 3600_000, lastYieldAt: now,
    });
    return row;
  };
  // A solid 3×3 stand of saplings: the middle tree is crowded on
  // every side; the corner trees have elbow room.
  const block = [];
  for (let dy = 0; dy < 3; dy++) for (let dx = 1; dx < 4; dx++) {
    const s = plotTile(1, dx, dy);
    block.push(grown(1, s.x, s.y, 'sapling'));
  }
  const center = block[4], corner = block[0];
  const flagsOf = (x, y) => {
    const s = latestState(a.conn);
    const h = s?.hs.find((row) => row[0] === 1);
    const pl = h?.[3].find((r) => r[0] === x && r[1] === y);
    return pl ? pl[4] : -1;
  };
  await waitFor(() => flagsOf(center.x, center.y) >= 0 && flagsOf(corner.x, corner.y) >= 0);
  assert.equal(flagsOf(center.x, center.y) & 2, 0, 'a tree hemmed in on all eight sides does not grow great');
  assert.ok(flagsOf(corner.x, corner.y) & 2, 'a tree with a free square beside it grows great');
  // Fell one neighbor (the author's shears, by way of the store) and
  // the middle tree has its elbow room.
  st.removePlanting(block[1].id);
  await waitFor(() => (flagsOf(center.x, center.y) & 2) !== 0);
  assert.ok(true, 'one free square is room enough');

  // Brightening: a garden row beside flowers is brightened; a row
  // standing alone is not.
  const near = plotTile(1, 0, 3), far = plotTile(1, 4, 3), fl = plotTile(1, 1, 3);
  grown(1, near.x, near.y, 'garden');
  grown(1, fl.x, fl.y, 'flowers');
  grown(1, far.x, far.y, 'garden');
  await waitFor(() => flagsOf(near.x, near.y) >= 0 && flagsOf(far.x, far.y) >= 0);
  assert.ok(flagsOf(near.x, near.y) & 16, 'flowers beside a row brighten it');
  assert.equal(flagsOf(far.x, far.y) & 16, 0, 'a row with no flowers beside it stands unbrightened');
  a.conn.ws.close();
});

// ---------------------------------------------------------------------------
// Fruitfulness for giving
// ---------------------------------------------------------------------------

test('fruitfulness: thriving plants yield produce; a brightened row yields double; produce gifts at the chest', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ growMs: 1000, produceMs: 250, darkTickMs: 50 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ada');
  Object.assign(a.p, { x: PLOT_ANCHORS[2][0] + 2.5, y: PLOT_ANCHORS[2][1] + 1.5 });
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  const st = handle.store;
  const now = Date.now();
  const rowTile = plotTile(2, 1, 1);
  const row = st.addPlanting(2, rowTile.x, rowTile.y, 'garden', now - 10_000);
  st.setPlantingGarden(row.id, {
    planterId: a.p.id, homeTownId: 1, growthMs: 2000,
    anchorAt: now, waterUntil: now + 3600_000, lastYieldAt: 0,
  });
  // The first change in the berry count is exactly one basket.
  await waitFor(() => st.stackCount(a.p.id, 'berries') >= 1);
  assert.equal(st.stackCount(a.p.id, 'berries'), 1, 'a thriving row yields a basket of berries');

  // Brighten it with flowers beside, and the next yield is two.
  const flTile = plotTile(2, 2, 1);
  const fl = st.addPlanting(2, flTile.x, flTile.y, 'flowers', now - 10_000);
  st.setPlantingGarden(fl.id, {
    planterId: a.p.id, homeTownId: 1, growthMs: 2000,
    anchorAt: now, waterUntil: now + 3600_000, lastYieldAt: now,
  });
  const before = st.stackCount(a.p.id, 'berries');
  st.setPlantingGarden(row.id, {
    planterId: a.p.id, homeTownId: 1, growthMs: 2000,
    anchorAt: Date.now(), waterUntil: Date.now() + 3600_000, lastYieldAt: 0,
  });
  let firstJump = 0;
  await waitFor(() => {
    const n = st.stackCount(a.p.id, 'berries');
    if (n > before) { firstJump = n - before; return true; }
    return false;
  });
  assert.equal(firstJump, 2, 'a brightened row yields double at a stroke');

  // Flowers themselves yield cut blooms.
  st.setPlantingGarden(fl.id, {
    planterId: a.p.id, homeTownId: 1, growthMs: 2000,
    anchorAt: Date.now(), waterUntil: Date.now() + 3600_000, lastYieldAt: 0,
  });
  await waitFor(() => st.stackCount(a.p.id, 'blooms') >= 1);

  // Produce is giftable at the chest, like seeds.
  const town = handle.internals.world.towns[0];
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  await sleep(300);
  send(a.conn, { t: 'chestgive', item: 'berries' });
  await waitFor(() => st.chestCount(1, 'berries') === 1);
  send(a.conn, { t: 'chesttake', item: 'berries' });
  await waitFor(() => st.chestCount(1, 'berries') === 0);
  assert.ok(st.stackCount(a.p.id, 'berries') >= 1, 'the basket came home again');
  a.conn.ws.close();
});

test('the pack tells the truth at once: a chest give and take refresh the inv feed', async (t) => {
  // Found in the play loop (Jan 1, 2027): chestGive/chestTake never
  // called sendInv, so produce — which lives only in the inv feed —
  // stayed in the pack's telling after it was given, and a taken
  // basket never appeared. Seeds hid the gap (their counts also
  // ride the state feed); the gear path already refreshed. This
  // test sits in a quiet world — no plantings, no yields — so no
  // unrelated inv push can mask a missing one.
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ada');
  const st = handle.store;
  st.addStack(a.p.id, 'berries', 2);
  const town = handle.internals.world.towns[0];
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  await sleep(300);
  const lastInv = () => { const inv = a.conn.msgs.filter((m) => m.t === 'inv').pop(); return inv && inv.stack; };
  send(a.conn, { t: 'chestgive', item: 'berries' });
  await waitFor(() => st.chestCount(1, 'berries') === 1);
  await sleep(400);
  assert.equal(lastInv() && lastInv().berries, 1, 'after the give, the pack feed shows one basket, not two');
  send(a.conn, { t: 'chesttake', item: 'berries' });
  await waitFor(() => st.chestCount(1, 'berries') === 0);
  await sleep(400);
  assert.equal(lastInv() && lastInv().berries, 2, 'after the take, the pack feed shows the basket home again');
  a.conn.ws.close();
});

test('the full larder: rows sometimes yield herb bundles, flower beds sometimes honeycomb; both gift at the chest', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ growMs: 1000, produceMs: 250, darkTickMs: 50 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ada');
  Object.assign(a.p, { x: PLOT_ANCHORS[2][0] + 2.5, y: PLOT_ANCHORS[2][1] + 1.5 });
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  const st = handle.store;
  const now = Date.now();
  const rowTile = plotTile(2, 1, 1);
  const row = st.addPlanting(2, rowTile.x, rowTile.y, 'garden', now - 10_000);
  st.setPlantingGarden(row.id, {
    planterId: a.p.id, homeTownId: 1, growthMs: 2000,
    anchorAt: now, waterUntil: now + 3600_000, lastYieldAt: 0,
  });
  const flTile = plotTile(2, 2, 1);
  const fl = st.addPlanting(2, flTile.x, flTile.y, 'flowers', now - 10_000);
  st.setPlantingGarden(fl.id, {
    planterId: a.p.id, homeTownId: 1, growthMs: 2000,
    anchorAt: now, waterUntil: now + 3600_000, lastYieldAt: 0,
  });
  // ~1 in 3 row yields is herbs; ~1 in 5 flower yields is honeycomb.
  // With a 250 ms produce timer both arrive quickly in practice.
  await waitFor(() => st.stackCount(a.p.id, 'herbs') >= 1);
  await waitFor(() => st.stackCount(a.p.id, 'honeycomb') >= 1);

  // Both ride the chest like every other produce.
  const town = handle.internals.world.towns[0];
  Object.assign(a.p, { x: town.chest_x + 0.5, y: town.chest_y + 0.5 });
  await sleep(300);
  send(a.conn, { t: 'chestgive', item: 'herbs' });
  await waitFor(() => st.chestCount(1, 'herbs') === 1);
  send(a.conn, { t: 'chesttake', item: 'herbs' });
  await waitFor(() => st.chestCount(1, 'herbs') === 0);
  assert.ok(st.stackCount(a.p.id, 'herbs') >= 1, 'the herb bundle came home again');
  send(a.conn, { t: 'chestgive', item: 'honeycomb' });
  await waitFor(() => st.chestCount(1, 'honeycomb') === 1);
  send(a.conn, { t: 'chesttake', item: 'honeycomb' });
  await waitFor(() => st.chestCount(1, 'honeycomb') === 0);
  assert.ok(st.stackCount(a.p.id, 'honeycomb') >= 1, 'the honeycomb came home again');
  a.conn.ws.close();
});

// ---------------------------------------------------------------------------
// Wild planting
// ---------------------------------------------------------------------------

// A tile of open wild ground in the Vale, well clear of the green's
// heart, no plot, nothing planted.
function wildSpot(handle, taken = []) {
  const { tileAt, plotIdAt } = handle.internals;
  for (let y = 34; y < 61; y++) for (let x = 2; x < 31; x++) {
    if (!['.', 'f'].includes(tileAt(x, y))) continue;
    if (plotIdAt(x, y) !== -1) continue;
    if (Math.hypot(x + 0.5 - 28.5, y + 0.5 - 30.5) < 13) continue;
    if (handle.store.plantingAt(x, y)) continue;
    if (taken.some(([tx, ty]) => Math.max(Math.abs(tx - x), Math.abs(ty - y)) < 3)) continue;
    return { x, y };
  }
  throw new Error('no wild spot found');
}

test('wild planting: open ground, breathing room, the measure by level, and release', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const w = await joinPlayer(handle, base, wsBase, makeCredential(), 'Wren');
  const st = handle.store;
  giveSeeds(handle, w.p, 'sapling', 12);
  assert.equal(wildCapFor(1), 6);
  assert.equal(wildCapFor(2), 9);
  assert.equal(wildCapFor(7), 24, 'the measure has a ceiling');
  assert.equal(wildCapFor(30), 24);

  // Plant on open ground in the wilds: it is hers, and it knows its
  // home town. (Item 65: Use opens the chooser; the pick plants.)
  const s1 = wildSpot(handle);
  Object.assign(w.p, { x: s1.x + 0.5, y: s1.y + 0.5 });
  await sleep(300); act(w.conn);
  await sleep(300); send(w.conn, { t: 'wildplant', seed: 'sapling' });
  await waitFor(() => st.plantingAt(s1.x, s1.y));
  const first = st.plantingAt(s1.x, s1.y);
  assert.equal(first.plot_id, -1);
  assert.equal(first.planter_id, w.p.id);
  assert.equal(first.home_town_id, 1);
  assert.equal(st.countWildPlantings(w.p.id), 1);

  // Breathing room: a step away is too close, and the refusal says so.
  const beside = [
    { x: s1.x + 1, y: s1.y }, { x: s1.x, y: s1.y + 1 }, { x: s1.x + 1, y: s1.y + 1 },
  ].find((c) => ['.', 'f'].includes(handle.internals.tileAt(c.x, c.y)) && handle.internals.plotIdAt(c.x, c.y) === -1);
  assert.ok(beside, 'an adjacent open tile exists');
  Object.assign(w.p, { x: beside.x + 0.5, y: beside.y + 0.5 });
  await sleep(300); act(w.conn);
  await sleep(300); send(w.conn, { t: 'wildplant', seed: 'sapling' });
  await sleep(400);
  assert.equal(st.allPlantings().filter((pl) => pl.plot_id === -1).length, 1, 'nothing was planted in the shadow of another');
  assert.ok(notes(w.conn).some((n) => n.includes('breathing room')), 'the refusal speaks of breathing room');

  // Fill her measure at level 1 — six in all — and the seventh is
  // refused, with the release path named.
  const taken = [[s1.x, s1.y]];
  for (let i = 0; i < 5; i++) {
    const s = wildSpot(handle, taken);
    taken.push([s.x, s.y]);
    const row = st.addPlanting(-1, s.x, s.y, 'sapling', Date.now());
    st.setPlantingGarden(row.id, {
      planterId: w.p.id, homeTownId: 1, growthMs: 0,
      anchorAt: Date.now(), waterUntil: Date.now() + 3600_000, lastYieldAt: Date.now(),
    });
  }
  assert.equal(st.countWildPlantings(w.p.id), 6);
  const s7 = wildSpot(handle, taken);
  Object.assign(w.p, { x: s7.x + 0.5, y: s7.y + 0.5 });
  await sleep(300); act(w.conn);
  await sleep(400);
  assert.equal(st.countWildPlantings(w.p.id), 6, 'the measure holds');
  assert.ok(notes(w.conn).some((n) => n.includes('Release one')), 'the refusal names the release path');

  // A level widens the measure: the same ground accepts her seed now.
  w.p.level = 2;
  await sleep(300); act(w.conn);
  await sleep(300); send(w.conn, { t: 'wildplant', seed: 'sapling' });
  await waitFor(() => st.plantingAt(s7.x, s7.y));
  assert.equal(st.countWildPlantings(w.p.id), 7);

  // Release (item 35, Daniel, Jan 1, 2027): gone means GONE — the
  // planting leaves the world entirely, and her measure has room
  // again. The deed is two-hearted: the first Use only arms it.
  Object.assign(w.p, { x: s1.x + 0.5, y: s1.y + 0.5 });
  send(w.conn, { t: 'release' });
  await sleep(400);
  assert.ok(st.plantingById(first.id), 'the first Use arms the release — nothing is gone yet');
  assert.ok(notes(w.conn).some((n) => n.includes('gone for good')), 'the arm speaks the consequence plainly');
  send(w.conn, { t: 'release' });
  await waitFor(() => !st.plantingById(first.id));
  assert.ok(!st.plantingAt(s1.x, s1.y), 'nothing stands where it grew');
  assert.equal(st.countWildPlantings(w.p.id), 6, 'and her measure has room again');
  w.conn.ws.close();
});

test('held light: a tended wild planting is a lamp; asleep, it holds nothing', async (t) => {
  const { handle } = await startTestServer({ darkTickMs: 50 });
  t.after(() => handle.close());
  const st = handle.store;
  const { tileAt } = handle.internals;
  const dark = handle.internals.dark;
  // Open ground that no light reaches while no hero stands near —
  // and, to keep the proof honest rather than lucky, ground no
  // monster stands near either: a beast beside the lamp would drink
  // its light inside the very tick that lights it (that is the
  // darkness working as designed, not the lamp failing). The test
  // body below is synchronous, so the country cannot move under it.
  const zones = handle.internals.zones();
  const inZone = (x, y) => zones.some((z) => x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1);
  const beastNear = (x, y) => handle.internals.monsters.some(
    (m) => Math.max(Math.abs(Math.floor(m.x) - x), Math.abs(Math.floor(m.y) - y)) <= 3
  );
  let spot = null;
  outer: for (let y = 34; y < 61; y++) for (let x = 2; x < 31; x++) {
    if (!['.', 'f'].includes(tileAt(x, y))) continue;
    if (handle.internals.plotIdAt(x, y) !== -1) continue;
    if (Math.hypot(x + 0.5 - 28.5, y + 0.5 - 30.5) < 20) continue;
    if (inZone(x, y) || beastNear(x, y)) continue;
    if (dark.isLitAt(x, y) || dark.isLitAt(x + 5, y)) continue;
    spot = { x, y }; break outer;
  }
  assert.ok(spot, 'found unlit wild ground');
  const keeper = st.createPlayer('Keeper', 100, 'gardener');
  const now = Date.now();
  const row = st.addPlanting(-1, spot.x, spot.y, 'sapling', now);
  st.setPlantingGarden(row.id, {
    planterId: keeper.id, homeTownId: 1, growthMs: 0,
    anchorAt: now, waterUntil: now + 600_000, lastYieldAt: now,
  });
  dark.tickDark(now);
  assert.ok(dark.isLitAt(spot.x, spot.y, now), 'the tended planting lights its own tile');
  assert.ok(dark.isLitAt(spot.x + 2, spot.y, now), 'and a little ground around it');
  assert.equal(dark.isLitAt(spot.x + 5, spot.y, now), false, 'a lamp is small — five tiles off is dark');

  // Let its drink run out and time pass: the plant sleeps, and the
  // light it held is gone — the plant itself unharmed.
  st.drinkPlanting(row.id, 0, now, now - 1000, now - 1000);
  const later = now + 200_000;
  dark.tickDark(later);
  assert.equal(dark.isLitAt(spot.x, spot.y, later), false, 'an untended planting holds no light');
  assert.ok(st.plantingById(row.id), 'asleep is not dead');
});

// ---------------------------------------------------------------------------
// Item 23 (Daniel, Jan 1, 2027): flowers could not be planted — a
// free square of his own garden offered only "Look". The world-view
// offer hinged on the ONE seed kind pre-selected in the panel: with
// the hand on an empty kind, a pouch holding other seeds still read
// as a dead end. Item 23 made the offer follow the pouch and plant
// on the spot.
//
// Item 27 (Daniel, later that morning) retired the planting half of
// it: "garden plots auto select what to plant but I want to pick."
// Use on a free own-plot square now OPENS the garden sheet on that
// square; nothing plants until the player picks a kind in the
// chooser — which still counts the store's truth, berries included
// (item 31: a berry plants a berry row). The tests below pin the
// item-27 law.
// ---------------------------------------------------------------------------

test('item 27: Use on a free own-plot square opens the chooser on that square — nothing plants until he picks', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'FlowerKeeper', 'gardener');
  Object.assign(a.p, plotTile(5, 2, 1));
  act(a.conn); // claim plot 5
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  giveSeeds(handle, a.p, 'flowers', 2);
  handle.store.addStack(a.p.id, 'berries', 1);
  Object.assign(a.p, plotTile(5, 2, 1));
  await sleep(300);
  act(a.conn); // Use on the free square: the sheet opens, focused there
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'garden'));
  const view = [...a.conn.msgs].reverse().find((m) => m.t === 'garden');
  assert.equal(view.own, true);
  assert.equal(view.focus, 7, 'the sheet opens on the square he used (row 1, column 2)');
  await sleep(300);
  assert.equal(handle.store.plantingsByPlot(5).length, 0, 'nothing planted itself — the pick is his');
  // He picks flowers: exactly those plant, exactly one seed spent.
  send(a.conn, { t: 'gplant', i: 7, seed: 'flowers' });
  await waitFor(() => handle.store.plantingsByPlot(5).length === 1);
  const row = handle.store.plantingsByPlot(5)[0];
  assert.equal(row.type, 'flowers', 'the picked kind is what gets planted');
  assert.equal(handle.store.seedsOf(a.p.id).flowers, 1, 'exactly one flower seed spent');
  // And a berry picked on the next square grows a berry row (item 31).
  send(a.conn, { t: 'gplant', i: 8, seed: 'berries' });
  await waitFor(() => handle.store.plantingsByPlot(5).length === 2);
  const brow = handle.store.plantingsByPlot(5).find((r) => r.x !== row.x || r.y !== row.y);
  assert.equal(brow.type, 'garden', 'a berry grows a berry row');
  assert.equal(handle.store.stackCount(a.p.id, 'berries'), 0, 'the berry itself was spent');
  a.conn.ws.close();
});

test('item 27: garden seed and acorns plant by the same pick — the hand no longer decides', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const g = await joinPlayer(handle, base, wsBase, makeCredential(), 'RowKeeper', 'gardener');
  Object.assign(g.p, plotTile(6, 2, 1));
  act(g.conn);
  await waitFor(() => handle.store.homesteadByOwner(g.p.id));
  giveSeeds(handle, g.p, 'garden', 1);
  Object.assign(g.p, plotTile(6, 2, 1));
  await sleep(300);
  act(g.conn); // opens the sheet; the pick follows
  await waitFor(() => g.conn.msgs.some((m) => m.t === 'garden'));
  assert.equal(handle.store.plantingsByPlot(6).length, 0, 'still unplanted before the pick');
  send(g.conn, { t: 'gplant', i: 7, seed: 'garden' });
  await waitFor(() => handle.store.plantingsByPlot(6).length === 1);
  assert.equal(handle.store.plantingsByPlot(6)[0].type, 'garden');
  const s = await joinPlayer(handle, base, wsBase, makeCredential(), 'AcornKeeper', 'gardener');
  Object.assign(s.p, plotTile(7, 2, 1));
  act(s.conn);
  await waitFor(() => handle.store.homesteadByOwner(s.p.id));
  giveSeeds(handle, s.p, 'sapling', 1);
  s.p.seed = 'flowers'; // the wild-planting hand is irrelevant to the sheet
  Object.assign(s.p, plotTile(7, 2, 1));
  await sleep(300);
  act(s.conn);
  await waitFor(() => s.conn.msgs.some((m) => m.t === 'garden'));
  send(s.conn, { t: 'gplant', i: 7, seed: 'sapling' });
  await waitFor(() => handle.store.plantingsByPlot(7).length === 1);
  assert.equal(handle.store.plantingsByPlot(7)[0].type, 'sapling');
  g.conn.ws.close(); s.conn.ws.close();
});

test('item 27: the garden sheet chooser counts the store’s truth, not a stale snapshot — berries included', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'SheetKeeper', 'gardener');
  Object.assign(a.p, plotTile(8, 2, 1));
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  // Seeds land in the store WITHOUT the runtime snapshot being
  // refreshed (the class of drift behind the dead offer): the
  // sheet must still count them truly.
  handle.store.addSeed(a.p.id, 'flowers', 3);
  assert.equal(a.p.seeds.flowers, 0, 'the snapshot is stale for this test');
  send(a.conn, { t: 'gopen' });
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'garden'));
  const view = [...a.conn.msgs].reverse().find((m) => m.t === 'garden');
  assert.equal(view.own, true);
  assert.deepEqual(view.seeds, { sapling: 0, garden: 0, flowers: 3, berries: 0 }, 'the chooser counts match the pouch truthfully');
  // And planting flowers from the sheet spends from that same truth.
  send(a.conn, { t: 'gplant', i: 0, seed: 'flowers' });
  await waitFor(() => handle.store.plantingsByPlot(8).length === 1);
  assert.equal(handle.store.plantingsByPlot(8)[0].type, 'flowers');
  assert.equal(handle.store.seedsOf(a.p.id).flowers, 2);
  a.conn.ws.close();
});

// ---------------------------------------------------------------------------
// The author's plantings view
// ---------------------------------------------------------------------------

test('the author sees every planting — planter, place, state — and can return one to the wild', async (t) => {
  const authorCred = makeCredential();
  const { handle, base, wsBase } = await startTestServer({ authorCredIds: [b64uEncode(authorCred.credId)] });
  t.after(() => handle.close());
  await registerPlayer(base, authorCred, 'Author', 'gardener');
  const st = handle.store;
  const hero = st.createPlayer('Planter', 100, 'gardener');
  st.claimPlot(4, hero.id);
  const spot = plotTile(4, 2, 2);
  const row = st.addPlanting(4, spot.x, spot.y, 'flowers', Date.now());
  st.setPlantingGarden(row.id, {
    planterId: hero.id, homeTownId: 1, growthMs: 0,
    anchorAt: Date.now(), waterUntil: Date.now() + 3600_000, lastYieldAt: Date.now(),
  });

  // The view is the author's alone.
  const anon = await fetch(base + '/author/api/plantings');
  assert.equal(anon.status, 401);
  const login = await authorLogin(base, authorCred);
  assert.equal(login.status, 200);
  const res = await fetch(base + '/author/api/plantings', { headers: { Authorization: 'Bearer ' + login.token } });
  assert.equal(res.status, 200);
  const view = await res.json();
  const mine = view.plantings.find((pl) => pl.id === row.id);
  assert.ok(mine, 'the planting is listed');
  assert.equal(mine.planter, 'Planter');
  assert.equal(mine.kind, 'garden');
  assert.equal(mine.type, 'flowers');
  assert.equal(mine.x, spot.x); assert.equal(mine.y, spot.y);
  assert.equal(mine.town, 'The Vale');
  assert.equal(mine.watered, true);

  // Removal returns the tile to the wild; an unknown id is a 404.
  const rm = await post(base, '/author/api/plantings/remove', { id: row.id });
  assert.equal(rm.status, 401, 'removal without the author’s token is refused');
  const gone = await fetch(base + '/author/api/plantings/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token },
    body: JSON.stringify({ id: row.id }),
  });
  assert.equal(gone.status, 200);
  assert.equal(st.plantingById(row.id), null, 'the tile is wild again');
  const missing = await fetch(base + '/author/api/plantings/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token },
    body: JSON.stringify({ id: 99999 }),
  });
  assert.equal(missing.status, 404);
});

// Item 42 (the 500-hero perf test): the homestead array was 73% of
// every state message, resent whole to everyone ten times a second.
// It now rides on change (a deed bumps the version) plus a slow
// staggered refresh. First state carries it; quiet ticks omit it;
// a deed brings it back at once; the refresh brings it back within
// a few seconds even when nobody does anything.
test('homesteads ride the state feed on change, not on every tick', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-hsver-'));
  const { handle, base, wsBase } = await startTestServer({ dbPath: path.join(dir, 't.db') });
  try {
    const cred = makeCredential();
    const { conn } = await joinPlayer(handle, base, wsBase, cred, 'Hedda', 'gardener');
    const states = () => conn.msgs.filter((m) => m.t === 's');
    await waitFor(() => states().length >= 4);
    assert.ok(Array.isArray(states()[0].hs), 'the first state carries the homesteads whole');
    assert.ok(states().slice(1).some((s) => s.hs === undefined), 'quiet ticks omit the homestead array');
    const n0 = states().length;
    send(conn, { t: 'hname', text: 'Hedda’s Rest' }); // a deed bumps the version even before it is judged
    await waitFor(() => states().slice(n0).some((s) => Array.isArray(s.hs)), 4000);
    const n1 = states().length;
    await waitFor(() => states().slice(n1).some((s) => Array.isArray(s.hs)), 9000); // the slow refresh, unprovoked
    conn.ws.close();
  } finally { handle.close(); }
});

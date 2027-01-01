'use strict';
// The combat & camera round (Daniel, Dec 31, 2026): three rulings.
// (1) Attacks are directional — a blow lands only on what stands
// in the arc the striker faces; nothing behind the striker is
// ever hit at honest distance. (Item 51, Jan 1, 2027, amended
// the geometry: the hero's arc is ±70° with a longer reach, a
// beast's bite stays ±60° and must be nearly on you, and at
// point-blank a hit is a hit for both sides — see
// combat-geometry.test.js.)
// (2) The camera always centers on the character (pinned in the
// client source here; proven on the real screen in the E2E).
// (3) No bad guys in town — town ground is absolute sanctuary:
// nothing spawns there, nothing steps onto it, no chase or bite
// crosses its border, and a hero standing on it is in no danger
// the pulse need respect.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { ARC_DOT, HERO_ARC_DOT } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);

// Park every monster but the staged one along the north edge,
// frozen, so the wilds do not improvise around a staged fight.
function parkMonsters(handle, except = null) {
  let i = 0;
  const until = Date.now() + 600_000;
  for (const m of handle.internals.monsters) {
    if (m === except) continue;
    m.x = 3.5 + (i % 8); m.y = 3.5; i++;
    m.moveCdUntil = until; m.biteCdUntil = until;
  }
}
function stageMonster(m, x, y) {
  const until = Date.now() + 600_000;
  m.x = x; m.y = y; m.deadUntil = 0; m.dazedUntil = 0;
  if (m.hp <= 0) m.hp = m.maxHp;
  m.moveCdUntil = until; m.biteCdUntil = until;
  return m;
}

async function joinHero(t, name, cls = 'wayfarer') {
  const ctx = await startTestServer();
  t.after(() => ctx.handle.close());
  const { ticket } = await registerPlayer(ctx.base, makeCredential(), name, cls);
  const conn = await tryConnect(ctx.wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...ctx.handle.internals.players.values()].some((q) => q.name === name));
  const p = [...ctx.handle.internals.players.values()].find((q) => q.name === name);
  return { ...ctx, conn, p };
}

const strike = (conn, p) => { p.atkCdUntil = 0; conn.ws.send(JSON.stringify({ t: 'hit' })); };

test('the arcs: a beast bites at ±60°, a hero swings at ±70° — the drawing shares the hero’s cone (item 51)', () => {
  assert.equal(ARC_DOT, 0.5);
  assert.ok(Math.abs(Math.cos(Math.PI / 3) - ARC_DOT) < 1e-9);
  assert.ok(Math.abs(Math.cos(7 * Math.PI / 18) - HERO_ARC_DOT) < 0.001, 'the hero’s cone is ±70°');
});

test('directional: a swing lands only inside the facing arc', async (t) => {
  const { handle, conn, p } = await joinHero(t, 'Duellist');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  parkMonsters(handle, gob);
  p.x = 20.5; p.y = 20.5; // open wild country, well clear of the town's heart
  p.face = { x: 1, y: 0 }; // facing east
  const cases = [
    // [dx, dy, lands, why]
    [1.0, 0, true, 'dead ahead is struck'],
    [0.71, -0.71, true, 'at 45° off the facing, inside the cone, is struck'],
    [0, -1.0, false, 'square on the flank (90°) is outside the cone'],
    [-1.0, 0, false, 'dead behind is never struck'],
    [-0.5, 0, true, 'at the back, point-blank, the blow lands — grappling has no facing (item 51)'],
    [-0.71, 0.71, false, 'behind and off the shoulder is never struck'],
  ];
  for (const [dx, dy, lands, why] of cases) {
    stageMonster(gob, p.x + dx, p.y + dy);
    gob.hp = gob.maxHp;
    strike(conn, p);
    await sleep(180);
    if (lands) assert.ok(gob.hp < gob.maxHp, why);
    else assert.equal(gob.hp, gob.maxHp, why);
  }
  conn.ws.close();
});

test('directional: the Iron Pot conks only what stands in its arc', async (t) => {
  const { handle, conn, p } = await joinHero(t, 'Conkcheck', 'gardener');
  const pot = handle.store.addGear('the-iron-pot', { ownerId: p.id });
  conn.ws.send(JSON.stringify({ t: 'equip', id: pot.id }));
  await waitFor(() => p.wDef && p.wDef.id === 'the-iron-pot');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  parkMonsters(handle, gob);
  p.x = 20.5; p.y = 20.5;
  p.face = { x: 1, y: 0 };
  const realRandom = Math.random;
  Math.random = () => 0; // the conk chance always comes up — when a blow lands at all
  try {
    stageMonster(gob, p.x - 1.0, p.y); // dead behind
    gob.hp = gob.maxHp;
    strike(conn, p);
    await sleep(200);
    assert.equal(gob.hp, gob.maxHp, 'a foe behind takes no blow from the Pot');
    assert.ok(gob.dazedUntil <= Date.now(), 'and is certainly not conked');
    stageMonster(gob, p.x + 1.0, p.y); // dead ahead
    gob.hp = gob.maxHp;
    strike(conn, p);
    await waitFor(() => gob.dazedUntil > Date.now(), 2000);
    assert.ok(gob.hp < gob.maxHp, 'the blow ahead lands');
    assert.ok(notes(conn).some((n) => n.includes('Conked')), 'and the conk is told');
  } finally {
    Math.random = realRandom;
  }
  conn.ws.close();
});

test('directional: a bite lands only in front of the beast', async (t) => {
  const { handle, p } = await joinHero(t, 'Bait');
  const wolf = handle.internals.monsters.find((m) => m.kind === 1 && !m.alpha);
  parkMonsters(handle, wolf);
  // The wolf is held in place (its movement — and so its turning —
  // is stayed, as tests hold monsters), facing east, teeth ready.
  stageMonster(wolf, 20.5, 20.5);
  wolf.fx = 1; wolf.fy = 0;
  wolf.moveCdUntil = Date.now() + 600_000;
  const max = handle.internals.maxHp(p);
  const tryBite = async (hx, hy) => {
    p.x = hx; p.y = hy; p.hp = max;
    wolf.biteCdUntil = 0;
    await sleep(320);
    return p.hp;
  };
  assert.ok(await tryBite(21.5, 20.5) < max, 'a hero in front of the wolf is bitten');
  assert.equal(await tryBite(19.5, 20.5), max, 'a hero behind the wolf is not bitten');
  assert.equal(await tryBite(20.5, 19.5), max, 'a hero on its flank is not bitten');
});

test('no bad guys in town: the Vale’s ground, the boot census, and the shove that cannot cross', async (t) => {
  const { handle, p } = await joinHero(t, 'Warden of the Green');
  const I = handle.internals;
  // The rebuilt measure: the Vale is a belted town like every other
  // now — its whole canvas is town ground, its belt is country.
  const town = I.world.towns[0];
  const plot0 = I.world.plots[0];
  const warrens = I.zones().find((z) => z.name === 'Goblin Warrens');
  assert.equal(I.isTownGround(town.cx, town.cy), true, 'the green is town ground');
  assert.equal(I.isTownGround(town.ox, town.cy), true, 'the canvas’s west edge at the street row is town');
  assert.equal(I.isTownGround(town.ox - 1, town.cy), false, 'one tile west, the belt is country');
  assert.equal(I.isTownGround(plot0.x + 2, plot0.y + 1), true, 'a homestead plot is town ground');
  assert.equal(I.isTownGround(warrens.lair.x, warrens.lair.y), false, 'the Goblin Warrens are not town, whatever else they are');
  // At boot, nothing hostile stands on town ground anywhere.
  for (const m of I.monsters) {
    assert.equal(I.isTownGround(Math.floor(m.x), Math.floor(m.y)), false,
      `no ${m.alpha || 'monster'} stands on town ground at boot`);
  }
  // The shove: every step a hostile takes passes through
  // moveMonsterAxis, and a blow's-worth of displacement in one call
  // cannot carry a body across the border.
  const gob = I.monsters.find((m) => m.kind === 0 && !m.alpha);
  const edgeX = town.ox - 0.4, edgeY = town.cy + 0.5;
  stageMonster(gob, edgeX, edgeY); // in the belt, one step west of the canvas
  const now = Date.now();
  I.moveMonsterAxis(gob, 2.0, 0, 0.3, now); // a mighty shove east, into town
  assert.equal(gob.x, edgeX, 'the shove dies at the border: the body does not move');
  I.moveMonsterAxis(gob, 0.3, 0, 0.3, now); // even a step whose circle would brush town ground
  assert.equal(gob.x, edgeX, 'a step that would touch sanctuary is refused whole');
  I.moveMonsterAxis(gob, 0, 0.5, 0.3, now); // south, along the country: free
  assert.ok(gob.y > edgeY, 'movement in the wilds is unhindered');
  // The walk-out allowance: a body found standing on town ground
  // (a relic of the world before the law) is never trapped there.
  stageMonster(gob, town.ox + 3.5, edgeY);
  I.moveMonsterAxis(gob, -1.0, 0, 0.3, now);
  assert.ok(gob.x < town.ox + 3.5, 'the bar refuses entry, never exit');
  assert.ok(p, 'the hero watches, unbitten, from the green');
});

test('no bad guys in town: a chase ends at the border, and the beast drifts home', async (t) => {
  const { handle, p } = await joinHero(t, 'Border Walker');
  const I = handle.internals;
  const wolf = I.monsters.find((m) => m.kind === 1 && !m.alpha);
  parkMonsters(handle, wolf);
  const town = I.world.towns[0];
  // A clear lane in the belt west of the canvas, near the street's
  // row: no tree or water between the border and the wolf's ground.
  const clearLane = (y) => {
    for (let x = town.ox - 7; x < town.ox; x++) if (!['.', 'd', '=', 'w', 'f', 'h'].includes(I.tileAt(x, y))) return false;
    return true;
  };
  let laneY = town.cy;
  while (!clearLane(laneY) && laneY < town.cy + 6) laneY++;
  assert.ok(clearLane(laneY), 'a clear lane stands west of the town');
  wolf.home = { x: town.ox - 7, y: laneY }; // its own country lies west, down the clear lane
  // In the belt west of the canvas, hard by the border: the hero
  // stands in the country, the wolf closes in — the chase is real
  // while both are wild, and it ends within sight of sanctuary.
  stageMonster(wolf, town.ox - 3.5, laneY + 0.5);
  wolf.moveCdUntil = 0; wolf.biteCdUntil = Date.now() + 600_000; // teeth stayed: this trial is about feet
  p.x = town.ox - 0.6; p.y = laneY + 0.5;
  await waitFor(() => Math.hypot(wolf.x - p.x, wolf.y - p.y) < 1.6, 4000);
  // The hero steps into sanctuary. From here: no bite, no chase,
  // no presence on town ground — and no lurking at the border.
  p.x = town.cx + 0.5; p.y = town.cy + 0.5;
  const hpFull = p.hp;
  let crossed = false;
  const t0 = Date.now();
  while (Date.now() - t0 < 2000) {
    if (I.isTownGround(Math.floor(wolf.x), Math.floor(wolf.y))) crossed = true;
    await sleep(50);
  }
  assert.equal(crossed, false, 'the wolf never set foot on town ground');
  assert.equal(p.hp, hpFull, 'and the hero in town was never bitten');
  // The drift that does the leaving engages at the border itself:
  // set the beast at the border with its quarry gone, and it walks
  // home down the lane rather than lurking.
  Object.assign(wolf, { x: town.ox - 1.5, y: laneY + 0.5 });
  const homeD0 = Math.hypot(wolf.x - (wolf.home.x + 0.5), wolf.y - (wolf.home.y + 0.5));
  await waitFor(() => Math.hypot(wolf.x - (wolf.home.x + 0.5), wolf.y - (wolf.home.y + 0.5)) < homeD0 - 0.3, 8000);
});

test('no bad guys in town: sanctuary is not danger — the pulse may ask in town', async (t) => {
  const { handle, p } = await joinHero(t, 'At Peace');
  const I = handle.internals;
  const wolf = I.monsters.find((m) => m.kind === 1 && !m.alpha);
  parkMonsters(handle, wolf);
  const town = I.world.towns[0];
  stageMonster(wolf, town.ox - 2.5, town.cy + 0.5); // in the country, teeth stayed, well within its hunting reach of the border
  wolf.moveCdUntil = Date.now() + 600_000;
  const now = Date.now();
  p.x = town.ox + 0.5; p.y = town.cy + 0.5; // the hero has stepped onto town ground
  p.lastCombatAt = now; // a blow struck a heartbeat ago, out in the wilds
  assert.equal(I.inDanger(p, now), false, 'on town ground, the fresh blow is no danger');
  p.lastCombatAt = 0; // and with no blow on the clock at all…
  assert.equal(I.inDanger(p, now), false, '…the wolf at the border is no danger either');
  p.x = town.ox - 3.5; p.y = town.cy + 0.5; // the same hero, the same wolf, back in the country
  assert.equal(I.inDanger(p, now), true, 'in the wilds, the wolf’s hunting reach is danger again');
});

test('no bad guys in town: a belted town’s canvas is sanctuary, its belt is country', async (t) => {
  const { handle, p } = await joinHero(t, 'Founder’s Friend');
  const I = handle.internals;
  const town = I.foundTown(null);
  assert.ok(town && town.id === 2, 'Miller’s Hollow is founded');
  assert.equal(I.isTownGround(town.cx, town.cy), true, 'the new town’s green is town ground');
  assert.equal(I.isTownGround(town.ox, town.oy), true, 'the canvas corner is town ground');
  assert.equal(I.isTownGround(town.ox - 5, town.cy), false, 'the Commons beyond the canvas is country');
  assert.equal(I.isTownGround(town.ox - 40, town.cy), false, 'the Marches are country, deeply');
  // After the founding stocks the new country, nothing hostile
  // stands on either town’s ground.
  for (const m of I.monsters) {
    assert.equal(I.isTownGround(Math.floor(m.x), Math.floor(m.y)), false,
      'no hostile stands on town ground after the founding');
  }
  // And the new town’s sanctuary is real at its very edge: a wolf
  // in the belt one step west of the canvas, a hero one step east
  // of it, well inside the wolf’s hunting reach — and no danger.
  const wolf = I.monsters.find((m) => m.kind === 1 && !m.alpha);
  stageMonster(wolf, town.ox - 0.5, town.cy + 0.5);
  wolf.moveCdUntil = Date.now() + 600_000;
  p.x = town.ox + 0.5; p.y = town.cy + 0.5;
  p.lastCombatAt = 0;
  assert.equal(I.inDanger(p, Date.now()), false, 'the new town’s edge is peace, as the Vale’s is');
});

test('the camera law is written in the client: the hero is the center, the rim is dark', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  // Pinned to the exact middle of the screen — no clamping that
  // slides the hero off-center at the world’s edge.
  assert.ok(html.includes('camX=myPos.x-vwT/2'), 'the camera centers on the hero’s x, unclamped');
  assert.ok(html.includes('camY=myPos.y-vhT/2'), 'the camera centers on the hero’s y, unclamped');
  assert.ok(!html.includes('clamp(myPos.x'), 'the old edge-clamped camera is gone');
  // Beyond the world’s edge, the unseen dark is what shows.
  assert.ok(html.includes("cx.fillStyle='#04050a';cx.fillRect(0,0,VW,VH)"), 'the ground beneath the world is the unseen dark');
  // The drawn sweep is the server’s hero cone, ±70°, no wider (item 51).
  assert.ok(html.includes('const ARC=7*Math.PI/18'), 'the sweep is drawn at the hero’s ±70°');
  assert.ok(html.includes('baseA-ARC+2*ARC*sw'), 'the blade travels exactly the cone');
});

test('eating: produce mends in the field, caps at whole, and is never eaten for nothing', async (t) => {
  const { handle, conn, p } = await joinHero(t, 'Snacker');
  const max = handle.internals.maxHp(p);
  handle.store.addStack(p.id, 'berries', 2);
  handle.store.addStack(p.id, 'herbs', 1);
  handle.store.addStack(p.id, 'honeycomb', 1);
  const eat = async (item) => { p.actCdUntil = 0; conn.ws.send(JSON.stringify({ t: 'eat', item })); await sleep(220); };
  // At full health the bite is refused kindly and nothing is spent.
  await eat('berries');
  assert.equal(p.hp, max, 'full health stays full');
  assert.equal(handle.store.stackCount(p.id, 'berries'), 2, 'nothing is eaten for nothing');
  assert.ok(notes(conn).some((n) => n.includes('hale and whole')), 'the refusal is a kind word');
  // Berries mend 4.
  p.hp = max - 10;
  await eat('berries');
  assert.equal(p.hp, max - 6, 'berries mend 4');
  assert.equal(handle.store.stackCount(p.id, 'berries'), 1, 'one basket is spent');
  // Honeycomb mends 8.
  p.hp = max - 20;
  await eat('honeycomb');
  assert.equal(p.hp, max - 12, 'honeycomb mends 8');
  // The herb bundle mends 12 — and never past whole.
  await eat('herbs');
  assert.equal(p.hp, max, 'herbs mend 12, capped at whole');
  assert.equal(handle.store.stackCount(p.id, 'herbs'), 0, 'the bundle is spent');
  conn.ws.close();
});

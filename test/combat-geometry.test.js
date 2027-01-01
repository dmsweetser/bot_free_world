'use strict';
// Item 51 (Daniel, Jan 1, 2027): combat geometry, rebalanced.
// (1) The hero's melee reaches further (every weapon +0.25 —
// the arm) and swings a wider arc (±70°, was ±60°).
// (2) A beast's bite must be nearly on you: 1.05 tiles, was 1.3.
// (3) Point-blank (inside 0.55) counts for both sides, facing
// or no facing — the shared arcDot carries the rule.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parkMonsters(handle, except = null) {
  let i = 0;
  const until = Date.now() + 600_000;
  for (const m of handle.internals.monsters) {
    if (m === except) continue;
    m.x = 3.5 + (i % 8); m.y = 3.5; i++;
    m.moveCdUntil = until; m.biteCdUntil = until;
  }
}
function stageMonster(m, x, y, bite = false) {
  const until = Date.now() + 600_000;
  m.x = x; m.y = y; m.deadUntil = 0; m.dazedUntil = 0;
  if (m.hp <= 0) m.hp = m.maxHp;
  m.moveCdUntil = until;
  m.biteCdUntil = bite ? 0 : until;
  return m;
}
async function joinHero(t, name) {
  const ctx = await startTestServer();
  t.after(() => ctx.handle.close());
  const { ticket } = await registerPlayer(ctx.base, makeCredential(), name, 'wayfarer');
  const conn = await tryConnect(ctx.wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...ctx.handle.internals.players.values()].some((q) => q.name === name));
  const p = [...ctx.handle.internals.players.values()].find((q) => q.name === name);
  return { ...ctx, conn, p };
}
const strike = (conn, p) => { p.atkCdUntil = 0; conn.ws.send(JSON.stringify({ t: 'hit' })); };

test('the hero’s swing: longer reach, wider arc (fists 1.35 → 1.60, cone ±70°)', async (t) => {
  const { handle, conn, p } = await joinHero(t, 'Longarm');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  parkMonsters(handle, gob);
  p.x = 20.5; p.y = 20.5;
  p.face = { x: 1, y: 0 }; // east
  const reach = (p.wDef ? p.wDef.reach : 1.35) + 0.25; // the weapon in hand, plus the arm
  const cases = [
    // [dx, dy, lands, why]
    [reach - 0.1, 0, true, 'just inside the lengthened reach, the blow lands'],
    [reach + 0.2, 0, false, 'beyond the lengthened reach, it still whiffs'],
    [0.51 * 1.2, -0.86 * 1.2, true, 'at 65° off the facing, inside the new ±70° cone (was outside ±60°)'],
    [0.34 * 1.2, -0.94 * 1.2, false, 'at 70°+ off the facing, outside even the widened cone'],
  ];
  for (const [dx, dy, lands, why] of cases) {
    stageMonster(gob, p.x + dx, p.y + dy);
    gob.hp = gob.maxHp;
    strike(conn, p);
    await sleep(200);
    if (lands) assert.ok(gob.hp < gob.maxHp, why);
    else assert.equal(gob.hp, gob.maxHp, why);
  }
  conn.ws.close();
});

test('the beast’s bite: nearly on you, or nothing — and point-blank counts from behind too', async (t) => {
  const { handle, conn, p } = await joinHero(t, 'Bitten');
  const gob = handle.internals.monsters.find((m) => m.kind === 0 && !m.alpha);
  parkMonsters(handle, gob);
  p.x = 20.5; p.y = 20.5;
  const maxHp = handle.internals.maxHp(p);
  // In front of the beast at 1.2 tiles: the old 1.3 range bit
  // from here; the new 1.05 does not.
  stageMonster(gob, p.x + 1.2, p.y, true);
  gob.fx = -1; gob.fy = 0; // facing the hero
  p.hp = maxHp;
  await sleep(600);
  assert.equal(p.hp, maxHp, 'at 1.2 tiles the teeth find nothing (bite range is 1.05 now)');
  // In front at 1.0: bitten.
  stageMonster(gob, p.x + 1.0, p.y, true);
  gob.fx = -1; gob.fy = 0;
  await waitFor(() => p.hp < maxHp, 3000);
  assert.ok(p.hp < maxHp, 'at 1.0 tiles the bite lands');
  // Behind the beast at grappling distance (0.4): the shared
  // point-blank rule — a hit is a hit, facing or no facing.
  p.hp = maxHp;
  stageMonster(gob, p.x + 0.4, p.y, true);
  gob.fx = 1; gob.fy = 0; // facing AWAY from the hero at its back
  await waitFor(() => p.hp < maxHp, 3000);
  assert.ok(p.hp < maxHp, 'at 0.4 tiles behind the beast, the bite still lands — point-blank');
  // Behind the beast at honest distance (1.0): nothing.
  p.hp = maxHp;
  stageMonster(gob, p.x + 1.0, p.y, true);
  gob.fx = 1; gob.fy = 0;
  await sleep(600);
  assert.equal(p.hp, maxHp, 'at 1.0 tiles behind the beast, its teeth find nothing');
  conn.ws.close();
});

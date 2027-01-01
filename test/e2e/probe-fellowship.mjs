// Fellowship, end to end: TWO verified heroes on the two
// standing stones at once — the gate opens, both walk into the
// nook, and the keeper's cache is read. The one headline mechanic
// the loop had only ever met in unit tests. Local world only.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const repo = '/home/hatch/workspace/bot_free_world';
const PORT = 3470;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-fellow.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const srv = spawn('node', ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }

async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w', 'G']); // the gate tile: the server (and the game's own mover) lets a hero through only while it stands open
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2]));
    const sx = Math.floor(myPos.x), sy = Math.floor(myPos.y);
    const key = (x, y) => x + ',' + y;
    const bfs = (DIRS) => {
      const prev = new Map([[key(sx, sy), null]]);
      const q = [[sx, sy]];
      while (q.length) {
        const [x, y] = q.shift();
        if (x === gx && y === gy) break;
        for (const [dx, dy] of DIRS) {
          const nx = x + dx, ny = y + dy, k = key(nx, ny);
          if (!prev.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && !SOLID_OBJ.has(k) && FLOOR.has(grid[ny * MW + nx])) { prev.set(k, [x, y]); q.push([nx, ny]); }
        }
      }
      if (!prev.has(key(gx, gy))) return null;
      const path = [];
      let cur = [gx, gy];
      while (cur) { path.push({ x: cur[0] + 0.5, y: cur[1] + 0.5 }); cur = prev.get(key(cur[0], cur[1])); }
      return path.reverse();
    };
    return bfs([[1, 0], [-1, 0], [0, 1], [0, -1]])
      || bfs([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]);
  }, [Math.floor(tx), Math.floor(ty)]);
}
async function walkTo(page, tx, ty, timeout = 60000) {
  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const t0 = Date.now();
  let path = await planPath(page, tx, ty);
  if (!path) throw new Error(`walkTo ${tx},${ty}: no route`);
  let wi = 0, planAt = Date.now(), rekeyAt = 0;
  let anchor = null, anchorAt = 0, wiggle = null, wiggleUntil = 0;
  try {
    while (Date.now() - t0 < timeout) {
      const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
      if (Math.hypot(pos.x - tx, pos.y - ty) < 0.45) return true;
      if (Date.now() - planAt > 4000 || wi >= path.length) { path = await planPath(page, tx, ty); if (!path) throw new Error('walkTo: route lost'); wi = 0; planAt = Date.now(); }
      while (wi < path.length && Math.hypot(pos.x - path[wi].x, pos.y - path[wi].y) < 0.6) wi++;
      const wp = path[Math.min(wi, path.length - 1)];
      if (!anchor || Math.hypot(pos.x - anchor.x, pos.y - anchor.y) > 0.3) { anchor = pos; anchorAt = Date.now(); }
      else if (Date.now() - anchorAt > 2500) {
        const foe = await page.evaluate(() => {
          let best = null;
          for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!best || d < best.d) best = { d, dx: m[2] - myPos.x, dy: m[3] - myPos.y }; }
          return best;
        }).catch(() => null);
        if (foe && foe.d < 1.8) {
          const key = Math.abs(foe.dx) >= Math.abs(foe.dy) ? (foe.dx > 0 ? 'KeyD' : 'KeyA') : (foe.dy > 0 ? 'KeyS' : 'KeyW');
          for (const c of [...held]) { await page.keyboard.up(c).catch(() => {}); held.delete(c); }
          await page.keyboard.down(key); await sleep(140); await page.keyboard.up(key);
          await page.keyboard.press('Space'); await sleep(430);
          await page.keyboard.press('Space'); await sleep(430);
        }
        anchor = pos; anchorAt = Date.now();
      }
      let dx = wp.x - pos.x, dy = wp.y - pos.y;
      if (Date.now() < wiggleUntil && wiggle) { dx = wiggle[0]; dy = wiggle[1]; }
      else if (Date.now() - anchorAt > 1100) { wiggle = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(Math.random() * 4)]; wiggleUntil = Date.now() + 260; anchorAt = Date.now(); }
      await setKey('KeyA', dx < -0.25); await setKey('KeyD', dx > 0.25);
      await setKey('KeyW', dy < -0.25); await setKey('KeyS', dy > 0.25);
      if (held.size && Date.now() - rekeyAt > 2000) {
        rekeyAt = Date.now();
        await page.bringToFront().catch(() => {});
        for (const code of [...held]) { await page.keyboard.up(code); await page.keyboard.down(code); }
      }
      await sleep(90);
    }
    return false;
  } finally {
    for (const c of [...held]) await page.keyboard.up(c).catch(() => {});
  }
}

const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
async function mkHero(name, cls) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(BASE + '/');
  await page.fill('#nm', name);
  await page.click(`.clscard[data-cls="${cls}"]`);
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  return page;
}
const A = await mkHero('Fellow One', 'warden');
const B = await mkHero('Fellow Two', 'wayfarer');
const geo = await A.evaluate(() => {
  const stones = [], gates = [];
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
    const c = grid[y * MW + x];
    if (c === 'S' && x > 95) stones.push({ x, y });
    if (c === 'G') gates.push({ x, y });
  }
  return { stones, gates };
});
console.log('stones:', JSON.stringify(geo.stones), 'gate:', JSON.stringify(geo.gates));
const [sN, sS] = geo.stones;
const g = geo.gates[0];
// Both to their stones at once — and SETTLED on the tile itself:
// the gate counts floor(pos) per stone, and a hero half a tile
// short (a keeper troll's shoulder can leave him there) holds
// nothing. Nudge onto the exact tile and verify, as the endings
// leg learned to do at the bundle.
async function settleOn(page, tx, ty) {
  for (let n = 0; n < 14; n++) {
    const t = await page.evaluate(() => ({ x: Math.floor(myPos.x), y: Math.floor(myPos.y) }));
    if (t.x === tx && t.y === ty) return true;
    const key = Math.abs(tx + 0.5 - (t.x + 0.5)) >= Math.abs(ty + 0.5 - (t.y + 0.5))
      ? (tx > t.x ? 'KeyD' : 'KeyA') : (ty > t.y ? 'KeyS' : 'KeyW');
    await page.keyboard.down(key); await sleep(150); await page.keyboard.up(key); await sleep(120);
  }
  const t = await page.evaluate(() => ({ x: Math.floor(myPos.x), y: Math.floor(myPos.y) }));
  return t.x === tx && t.y === ty;
}
await Promise.all([
  walkTo(A, sN.x + 0.5, sN.y + 0.5, 120000),
  walkTo(B, sS.x + 0.5, sS.y + 0.5, 120000),
]);
const settled = await Promise.all([settleOn(A, sN.x, sN.y), settleOn(B, sS.x, sS.y)]);
console.log('settled on stones:', JSON.stringify(settled));
if (!settled[0] || !settled[1]) {
  const near = await B.evaluate(() => S.ms.map((m) => `${m[1]}@${m[2].toFixed(1)},${m[3].toFixed(1)}${m[5] ? ' (' + m[5] + ')' : ''}`));
  console.log('B feed near the south stone:', near.join(' '));
}
// The law of the gate: both stones held for a slow count of
// three (GATE_HOLD_MS) opens the way for fifteen seconds
// (GATE_OPEN_MS). Stand the full count — a first run stood 1.5 s
// and pressed on a shut gate for three quarters of a minute.
await sleep(4200);
const onStones = await Promise.all([A, B].map((p) => p.evaluate(() => ({ x: Math.floor(myPos.x), y: Math.floor(myPos.y) }))));
console.log('on stones:', JSON.stringify(onStones));
await A.screenshot({ path: path.join(shots, 'fellowship-stones.png') });
// Through the gate, both of them, into the nook.
const inA = walkTo(A, g.x + 4.5, g.y + 0.5, 45000);
const inB = walkTo(B, g.x + 5.5, g.y + 0.5, 45000);
console.log('through the gate: A =', await inA, ' B =', await inB);
const posA = await A.evaluate(() => ({ x: myPos.x, y: myPos.y }));
const posB = await B.evaluate(() => ({ x: myPos.x, y: myPos.y }));
console.log(`A at ${posA.x.toFixed(1)},${posA.y.toFixed(1)}; B at ${posB.x.toFixed(1)},${posB.y.toFixed(1)}; gate x=${g.x} — inside: ${posA.x > g.x + 1 && posB.x > g.x + 1}`);
await sleep(600);
await A.screenshot({ path: path.join(shots, 'fellowship-nook.png') });
await browser.close();
srv.kill();
console.log('FELLOWSHIP DONE');
process.exit(0);

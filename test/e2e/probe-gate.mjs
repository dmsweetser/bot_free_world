// The fellowship gate, alone: one hero, two stones. Stand on one
// stone, then try to walk through the gate — it must refuse a
// single pair of feet. Then feel the Troll's Hill country at
// fighting weight. Local world only.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const repo = '/home/hatch/workspace/bot_free_world';
const PORT = 3468;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-gate.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function boot() {
  const srv = spawn('node', ['server.js'], {
    cwd: repo,
    env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
    stdio: 'pipe',
  });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  return srv;
}
async function waitUp() { for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch {} await sleep(250); } throw new Error('no server'); }
let srv = boot(); await waitUp();

async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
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
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.fill('#nm', 'Gate Keeper');
await page.click('.clscard[data-cls="warden"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });

// The hollow's furniture, read from the world: the Stone (kind 7
// name), the two standing stones ('S' tiles east), the gate ('G').
const geo = await page.evaluate(() => {
  const stone = OBJL.find((o) => o[3] === 'The Stone of the Promise');
  const stones = [], gates = [];
  for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
    const c = grid[y * MW + x];
    if (c === 'S' && x > 95) stones.push({ x, y });
    if (c === 'G') gates.push({ x, y });
  }
  return { stone: { x: stone[1], y: stone[2] }, stones, gates };
});
console.log('hollow geometry:', JSON.stringify(geo));
const s0 = geo.stones[0];
await walkTo(page, s0.x + 0.5, s0.y + 0.5, 90000);
await sleep(800);
await page.screenshot({ path: path.join(shots, 'gate-one-stone.png') });
// Try to walk through the gate alone: aim at the nook's heart.
const g = geo.gates[0];
const through = await walkTo(page, g.x + 4.5, g.y + 0.5, 30000).catch(() => false);
const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
console.log(`gate solo attempt: walked-through=${through} hero at ${pos.x.toFixed(1)},${pos.y.toFixed(1)} gate at ${g.x},${g.y} — INSIDE nook: ${pos.x > g.x + 1}`);
await page.screenshot({ path: path.join(shots, 'gate-refused.png') });
await browser.close();
srv.kill();
console.log('GATE PROBE DONE');
process.exit(0);

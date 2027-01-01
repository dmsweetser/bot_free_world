// The lingering tour: enter as a player would and WANDER — green,
// board, garden, the hollow and its Stone, two zones, the long
// road to Miller's Hollow — screenshotting the telling places for
// the loop's looks judgment. Local world only, as always.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const PORT = 3466;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-tour.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }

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
      if (Math.hypot(pos.x - tx, pos.y - ty) < 0.45) return;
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
    throw new Error(`walkTo ${tx},${ty}: timed out`);
  } finally {
    for (const c of [...held]) await page.keyboard.up(c).catch(() => {});
  }
}
const standOf = (page, fn) => page.evaluate(fn);
const boardStand = (page) => page.evaluate(() => { const i = grid.indexOf('P'); return { x: (i % MW) + 0.5, y: Math.floor(i / MW) + 1.5 }; });
const objStand = (page, name, dy = 1.5) => page.evaluate(([n, d]) => { const o = OBJL.find((q) => q[3] === n); return o ? { x: o[1] + 0.5, y: o[2] + d } : null; }, [name, dy]);
const shot = (page, name) => page.screenshot({ path: path.join(shots, name) });

const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.fill('#nm', 'Tour Walker');
await page.click('.clscard[data-cls="wayfarer"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
await shot(page, 'tour-welcome.png');
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
await sleep(600);
await shot(page, 'tour-green.png');
console.log('green ok');

// The board, opened.
const bs = await boardStand(page);
await walkTo(page, bs.x, bs.y, 60000);
await page.keyboard.press('KeyE');
await page.waitForSelector('#board', { state: 'visible', timeout: 8000 });
await sleep(400);
await shot(page, 'tour-board.png');
await page.click('#adclose');
console.log('board ok');

// The hollow and the Stone.
const ss = await objStand(page, 'The Stone of the Promise');
await walkTo(page, ss.x, ss.y, 120000);
await sleep(400);
await shot(page, 'tour-stone.png');
await page.keyboard.press('KeyE');
await sleep(600);
await shot(page, 'tour-stone-read.png');
console.log('stone ok');

// The Warrens: north up the middle, east along the top.
await walkTo(page, 78.5, 9.5, 150000).catch(() => {});
const ls = await objStand(page, 'Goblin Warrens');
await walkTo(page, ls.x, ls.y, 150000).catch(() => {});
await sleep(600);
await shot(page, 'tour-warrens.png');
console.log('warrens ok');

// Home, then the long road east to Miller's Hollow — founded for
// the tour by seeding settlers directly, the way the towns
// journey does (registration-driven founding, simulated).
await walkTo(page, bs.x, bs.y, 150000).catch(() => {});
await shot(page, 'tour-home-again.png');
await browser.close();
srv.kill();
console.log('TOUR PART 1 DONE');
process.exit(0);

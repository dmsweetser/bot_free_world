// Probe: replay run 7's bundle-leg opening with the harness's own
// walkTo copied verbatim, instrumented — register, gather at the
// east bush, then walkTo the Wolfwood heart, logging everything
// walkTo sees (path length, errors, key state, socket state).
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3464;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-walkprobe.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('PAGEERROR:', e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.fill('#nm', 'Walk Probe');
await page.click('.clscard[data-cls="wayfarer"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });

// --- the harness's planPath/walkTo, verbatim, with logging ---
async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2]));
    const sx = Math.floor(myPos.x), sy = Math.floor(myPos.y);
    const key = (x, y) => x + ',' + y;
    const prev = new Map([[key(sx, sy), null]]);
    const q = [[sx, sy]];
    while (q.length) {
      const [x, y] = q.shift();
      if (x === gx && y === gy) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, k = key(nx, ny);
        if (!prev.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && !SOLID_OBJ.has(k) && FLOOR.has(grid[ny * MW + nx])) { prev.set(k, [x, y]); q.push([nx, ny]); }
      }
    }
    if (!prev.has(key(gx, gy))) return null;
    const path = [];
    let cur = [gx, gy];
    while (cur) { path.push({ x: cur[0] + 0.5, y: cur[1] + 0.5 }); cur = prev.get(key(cur[0], cur[1])); }
    return path.reverse();
  }, [Math.floor(tx), Math.floor(ty)]);
}

// gather at the nearest ripe bush (the run-7 opening)
let stands = [];
for (let t = 0; t < 48 && !stands.length; t++) {
  stands = await page.evaluate(() => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const out = [];
    for (const n of S.fg) {
      if (n[2] !== 0 || n[3] !== 1 || grid[n[1] * MW + n[0]] !== 'b') continue;
      for (const [dx, dy] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
        const sx = n[0] + dx, sy = n[1] + dy;
        if (!FLOOR.has(grid[sy * MW + sx])) continue;
        out.push({ x: sx + 0.5, y: sy + 0.5, d: Math.hypot(sx + 0.5 - myPos.x, sy + 0.5 - myPos.y) });
      }
    }
    return out.filter((s) => s.d <= 50).sort((a, b) => a.d - b.d).slice(0, 5);
  });
  if (!stands.length) await sleep(5000);
}
console.log('stands:', JSON.stringify(stands));
const s0 = stands[0];
const p1 = await planPath(page, s0.x, s0.y);
console.log('path to bush stand:', p1 ? p1.length + ' waypoints' : 'NULL');
// walk there with raw keys along the path (simple version)
async function walkPath(path, timeout = 90000) {
  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const t0 = Date.now(); let wi = 0;
  try {
    while (Date.now() - t0 < timeout) {
      const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
      const tgt = path[path.length - 1];
      if (Math.hypot(pos.x - tgt.x, pos.y - tgt.y) < 0.45) return true;
      while (wi < path.length && Math.hypot(pos.x - path[wi].x, pos.y - path[wi].y) < 0.6) wi++;
      const wp = path[Math.min(wi, path.length - 1)];
      await setKey('KeyA', wp.x - pos.x < -0.25); await setKey('KeyD', wp.x - pos.x > 0.25);
      await setKey('KeyW', wp.y - pos.y < -0.25); await setKey('KeyS', wp.y - pos.y > 0.25);
      await sleep(90);
    }
    return false;
  } finally { for (const c of [...held]) await page.keyboard.up(c).catch(() => {}); }
}
console.log('walked to bush:', await walkPath(p1));
await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('Gather garden seeds'), null, { timeout: 9000 });
await page.keyboard.press('KeyE');
await page.waitForFunction(() => (S.me.sd || [0, 0, 0, 0])[1] >= 1, null, { timeout: 8000 });
const at = await page.evaluate(() => ({ x: myPos.x, y: myPos.y, hp: S.me.hp, active: document.activeElement && document.activeElement.id }));
console.log('gathered. hero at', JSON.stringify(at));
// now the run-7 seek step: planPath to the Wolfwood heart
const wolf = await page.evaluate(() => OBJL.find((o) => o[3] === 'Wolfwood'));
console.log('wolf obj:', JSON.stringify(wolf));
const heart = { x: wolf[1] + 0.5, y: wolf[2] + 0.5 };
const p2 = await planPath(page, heart.x, heart.y);
console.log('path to heart:', p2 ? p2.length + ' waypoints, first ' + JSON.stringify(p2.slice(0, 3)) : 'NULL');
console.log('walked toward heart 20s:', await walkPath(p2, 20000));
const at2 = await page.evaluate(() => ({ x: myPos.x, y: myPos.y, hp: S.me.hp }));
console.log('hero now at', JSON.stringify(at2));
await browser.close();
srv.kill();
process.exit(0);

// The lingering tour, part 2: found Miller's Hollow the way the
// towns journey does (settlers seeded, then one more arrival tips
// the world), walk its green, open its chest, then walk the long
// road home to the Vale and tend a garden there. Local only.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const repo = '/home/hatch/workspace/bot_free_world';
const PORT = 3467;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-tour2.db';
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
async function waitUp() { for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch {} await sleep(250); } throw new Error('server never came up'); }

// Boot once to found the Vale, stop, seed the settlers, reboot.
let srv = boot(); await waitUp(); srv.kill('SIGTERM'); await sleep(800);
{
  const Database = createRequire(path.join(repo, 'noop.js'))('better-sqlite3');
  const db = new Database(DB);
  const insP = db.prepare('INSERT INTO players (name, color) VALUES (?, 100)');
  const insH = db.prepare('INSERT INTO homesteads (plot_id, owner_id) VALUES (?, ?)');
  for (let i = 0; i < 24; i++) { const info = insP.run('Settler ' + (i + 1)); insH.run(i, info.lastInsertRowid); }
  db.close();
}
srv = boot(); await waitUp();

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
      const dead = await page.evaluate(() => document.getElementById('death').style.display === 'flex').catch(() => false);
      if (dead) { await page.click('#deathOk').catch(() => {}); await sleep(300); }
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
const shot = (page, name) => page.screenshot({ path: path.join(shots, name) });

const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.fill('#nm', 'Tour Walker');
await page.click('.clscard[data-cls="gardener"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
await page.waitForFunction(() => S.me.tn === "Miller's Hollow", null, { timeout: 10000 });
await sleep(600);
await shot(page, 'tour-millers-green.png');
console.log('millers green ok');

// Claim a Miller's Hollow plot and open its garden (the Vale's
// plots all belong to the seeded settlers — that is what founded
// this town — so the newcomer's home is here).
const plot = await page.evaluate(() => {
  for (let y = 0; y < MH - 3; y++) for (let x = 158; x < MW - 4; x++) {
    if (grid[y * MW + x] !== 'p') continue;
    let block = true;
    for (let dy = 0; dy < 4 && block; dy++) for (let dx = 0; dx < 5; dx++) if (grid[(y + dy) * MW + (x + dx)] !== 'p') { block = false; break; }
    if (block) return { x: x + 2.5, y: y + 2.5 };
  }
  return null;
});
await walkTo(page, plot.x, plot.y, 90000);
await page.keyboard.press('KeyE');
await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
await page.click('#panelBtn');
await page.waitForSelector('#gardenBtn', { state: 'visible', timeout: 8000 });
await page.click('#gardenBtn');
await page.waitForSelector('#garden', { state: 'visible', timeout: 8000 });
await sleep(500);
await shot(page, 'tour-garden.png');
await page.click('#gClose');
await page.click('#drawerX').catch(() => {});
console.log('garden ok');

// Its chest, opened.
const chest = await page.evaluate(() => { const c = OBJL.find((o) => o[0] === 0); return c ? { x: c[1] + 0.5, y: c[2] + 1.5 } : null; });
await walkTo(page, chest.x, chest.y, 60000);
await page.keyboard.press('KeyE');
await page.waitForSelector('#chest', { state: 'visible', timeout: 8000 });
await sleep(400);
await shot(page, 'tour-millers-chest.png');
await page.click('#chestClose');
console.log('millers chest ok');

// The long road west to the Vale.
const bs = await page.evaluate(() => {
  let best = null;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== 'P') continue;
    const x = i % MW, y = Math.floor(i / MW);
    if (!best || x < best.x) best = { x, y };
  }
  return { x: best.x + 0.5, y: best.y + 1.5 };
});
await walkTo(page, bs.x, bs.y, 300000);
await page.waitForFunction(() => S.me.tn === 'The Vale', null, { timeout: 10000 });
await sleep(400);
await shot(page, 'tour-road-home.png');
console.log('road home ok');

await browser.close();
srv.kill();
console.log('TOUR PART 2 DONE');
process.exit(0);

// The parade ground — a LOCAL-ONLY art inspection harness for
// bot_free_world. Standing rule (Daniel, Dec 31 2026): no bot ever
// enters the live world; this boots a throwaway server on localhost
// with a temporary database, walks in through the real gate, then
// freezes the frame loop and paints close-up lineups with the
// client's own draw functions — every calling, every monster variant,
// the alphas, and the cast under all three lights of the Darkness
// (lit / remembered / at the light's edge), plus a terrain strip.
//
// Run: node scripts/parade.mjs [outPrefix]
// Screenshots land in test/e2e/shots/<outPrefix>*.png (default
// prefix "parade-").

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');
const shots = path.join(repo, 'test', 'e2e', 'shots');
fs.mkdirSync(shots, { recursive: true });
const prefix = process.argv[2] || 'parade-';

const require2 = createRequire(path.join(process.env.HOME, 'workspace/survival-game/tests/node_modules', 'noop.js'));
const { chromium } = require2('playwright-core');
const EXE = path.join(process.env.HOME, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');

const PORT = 3225;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-parade.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn('node', ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let browser;
try {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch { /* not yet */ }
    await sleep(250);
  }
  browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Parade Master');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);

  // Freeze the world; the canvas is ours now.
  await page.evaluate(() => { try { ws.close(); } catch { /* already gone */ } S = null; });
  await sleep(300);

  const paint = (fn) => page.evaluate(fn);

  // ---------- Sheet 1: the four callings, portrait-close ----------
  await paint(() => {
    TILE = 150;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // a meadow backdrop with a worn path down the middle
    for (let y = 0; y < 8; y++) for (let x = 0; x < 11; x++) cx.drawImage(spr.grass[(x * 3 + y * 7) % 6], x * TILE, y * TILE, TILE, TILE);
    for (let y = 0; y < 8; y++) cx.drawImage(spr.dirt[y % 3], 5 * TILE, y * TILE, TILE, TILE);
    // Looks follow the class now (the redesign): two portraits per
    // calling, told apart by cloak, gear, and face — the Gardener
    // at the end carries the Iron Pot, the class's own treasure.
    const cast = [
      { cls: 'wayfarer', look: 'pathfinder', color: cloakCol(128), wd: 10, ad: 4, fv: FV[2], seed: 11 },
      { cls: 'wayfarer', look: 'pathfinder', color: cloakCol(88), wd: 11, ad: 1, fv: FV[2], seed: 23, moving: true, phase: 1.1 },
      { cls: 'warden', look: 'thorns', color: cloakCol(222), wd: 1, ad: 2, fv: FV[2], seed: 7 },
      { cls: 'warden', look: 'thorns', color: cloakCol(4), wd: 6, ad: 4, fv: FV[1], seed: 31, swing: 0.45 },
      { cls: 'lorekeeper', look: 'chronicler', color: cloakCol(272), wd: 5, ad: 3, fv: FV[2], seed: 5 },
      { cls: 'lorekeeper', look: 'chronicler', color: cloakCol(208), wd: 4, ad: 0, fv: FV[2], seed: 41 },
      { cls: 'gardener', look: 'orchard-keeper', color: cloakCol(42), wd: 4, ad: 1, fv: FV[3], seed: 17 },
      { cls: 'gardener', look: 'orchard-keeper', color: cloakCol(152), wd: 12, ad: 6, fv: FV[2], seed: 53, moving: true, phase: 2.4 },
    ];
    cast.forEach((o, i) => {
      const col = i % 4, row = (i / 4) | 0;
      drawFigure((col * 2.6 + 1.3) * TILE, (row * 3.4 + 2.9) * TILE, { scale: 1, swing: 0, ...o });
    });
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, prefix + 'heroes.png') });

  // ---------- Sheet 2: the monsters, every variant + alphas ----------
  await paint(() => {
    TILE = 150;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 11; x++) cx.drawImage(spr.grass[(x * 5 + y * 3) % 6], x * TILE, y * TILE, TILE, TILE);
    camX = 0; camY = 0;
    const M = (kind, variant, name, gx, gy, hp = 100) => drawMonster({ idx: gx * 31 + gy * 7 + kind, kind, variant, name, hp, x: gx, y: gy }, performance.now());
    // goblins across the top: spearman, brute, sneak, and Old Grubjaw
    M(0, 0, null, 1.3, 2.2); M(0, 1, null, 3.9, 2.2); M(0, 2, null, 6.5, 2.2); M(0, 1, 'Old Grubjaw', 9.1, 2.2);
    // wolves: grey, black, scarred, and Greyfang
    M(1, 0, null, 1.3, 4.6); M(1, 1, null, 3.9, 4.6); M(1, 2, null, 6.5, 4.6, 62); M(1, 2, 'Greyfang', 9.1, 4.6);
    // spiders: brown, black, red-marked, and the Widow
    M(2, 0, null, 1.3, 6.4); M(2, 1, null, 3.9, 6.4); M(2, 2, null, 6.5, 6.4); M(2, 2, 'The Widow of the Webs', 9.1, 6.4);
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, prefix + 'monsters.png') });

  // ---------- Sheet 3: trolls, big ----------
  await paint(() => {
    TILE = 170;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    for (let y = 0; y < 7; y++) for (let x = 0; x < 10; x++) cx.drawImage(spr.hollow[(x + y) % 3], x * TILE, y * TILE, TILE, TILE);
    camX = 0; camY = 0;
    drawMonster({ idx: 901, kind: 3, variant: 0, name: null, hp: 100, x: 1.8, y: 4.6 }, performance.now());
    drawMonster({ idx: 902, kind: 3, variant: 1, name: null, hp: 100, x: 4.6, y: 4.6 }, performance.now());
    drawMonster({ idx: 903, kind: 3, variant: 1, name: 'Boulderback', hp: 78, x: 7.6, y: 4.6 }, performance.now());
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, prefix + 'trolls.png') });

  // ---------- Sheet 4: the cast in the three lights ----------
  await paint(() => {
    TILE = 120;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const band = (row, mode) => {
      const y0 = row * 2.95 * TILE;
      for (let y = 0; y < 3; y++) for (let x = 0; x < 13; x++) cx.drawImage(spr.grass[(x * 3 + y * 5 + row) % 6], x * TILE, (row * 2.95 + y) * TILE, TILE, TILE);
      camX = 0; camY = 0;
      const fy = (row * 2.95 + 2.45);
      drawFigure(1.6 * TILE, fy * TILE, { cls: 'warden', look: 'thorns', color: cloakCol(4), wd: 6, ad: 4, fv: FV[2], seed: 31, scale: 1 });
      drawMonster({ idx: 71, kind: 0, variant: 1, name: null, hp: 100, x: 3.6, y: fy - 0.38 }, performance.now());
      drawMonster({ idx: 72, kind: 1, variant: 2, name: null, hp: 100, x: 5.9, y: fy - 0.38 }, performance.now());
      drawMonster({ idx: 73, kind: 2, variant: 2, name: null, hp: 100, x: 8.0, y: fy - 0.38 }, performance.now());
      drawMonster({ idx: 74, kind: 3, variant: 0, name: null, hp: 100, x: 10.6, y: fy - 0.38 }, performance.now());
      if (mode === 1) { // remembered: the flat veil of memory
        cx.fillStyle = 'rgba(9,11,26,0.55)'; cx.fillRect(0, y0, 13 * TILE, 2.95 * TILE);
      } else if (mode === 2) { // the light's edge: dark, but for one ring
        cx.fillStyle = '#04050a'; cx.fillRect(0, y0, 13 * TILE, 2.95 * TILE);
        const gx = 1.6 * TILE, gy = (fy - 0.7) * TILE;
        const g = cx.createRadialGradient(gx, gy, TILE * 0.3, gx, gy, TILE * 3.4);
        g.addColorStop(0, 'rgba(255,196,90,0.20)'); g.addColorStop(0.55, 'rgba(255,180,80,0.07)'); g.addColorStop(1, 'rgba(0,0,0,0)');
        cx.fillStyle = g; cx.fillRect(0, y0, 13 * TILE, 2.95 * TILE);
        // the near cast stands inside the ring; the far troll is cut by it
        drawFigure(1.6 * TILE, fy * TILE, { cls: 'warden', look: 'thorns', color: cloakCol(4), wd: 6, ad: 4, fv: FV[2], seed: 31, scale: 1 });
        drawMonster({ idx: 71, kind: 0, variant: 1, name: null, hp: 100, x: 3.6, y: fy - 0.38 }, performance.now());
        cx.save();
        const cut = cx.createLinearGradient(9.2 * TILE, 0, 11.6 * TILE, 0);
        cut.addColorStop(0, 'rgba(4,5,10,0)'); cut.addColorStop(1, 'rgba(4,5,10,0.97)');
        drawMonster({ idx: 74, kind: 3, variant: 0, name: null, hp: 100, x: 10.6, y: fy - 0.38 }, performance.now());
        cx.fillStyle = cut; cx.fillRect(9 * TILE, y0, 4 * TILE, 2.95 * TILE);
        cx.restore();
      }
    };
    band(0, 0); band(1, 1); band(2, 2);
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, prefix + 'light-states.png') });

  // ---------- Sheet 5: the terrain strip ----------
  await paint(() => {
    TILE = 96;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cx.fillStyle = '#59853a'; cx.fillRect(0, 0, 1560, 1060);
    const floors = [spr.grass[0], spr.grass[3], spr.dirt[0], spr.forest[0], spr.hollow[0], spr.plot[0], spr.water, spr.bridge];
    floors.forEach((s, i) => cx.drawImage(s, i * 192 + 8, 8, 176, 176));
    const talls = [spr.tree[0], spr.tree[1], spr.oak, spr.orchard, spr.bush, spr.hedge, spr.rock, spr.hill];
    talls.forEach((s, i) => { cx.drawImage(spr.grass[i % 6], i * 192 + 8, 220, 176, 176); cx.drawImage(s, i * 192 + 8, 220 - 40, 176, 216); });
    const objs = [spr.burrow, spr.board, spr.stone, spr.promise, spr.tower, spr.chapel, spr.chest, spr.lair];
    objs.forEach((s, i) => { cx.drawImage(spr.grass[(i + 2) % 6], i * 192 + 8, 470, 176, 176); cx.drawImage(s, i * 192 + 8, 470 - 30, 176, 206); });
    const more = [spr.coppice, spr.pile, spr.crates, spr.ruin, spr.site, spr.bwall, spr.broof, spr.coppice];
    more.forEach((s, i) => { cx.drawImage(spr.grass[(i + 4) % 6], i * 192 + 8, 720, 176, 176); cx.drawImage(s, i * 192 + 8, 720, 176, 176); });
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, prefix + 'terrain.png') });

  // ---------- Sheet 6: the boundary strip (final phase, Inc 1) ----------
  await paint(() => {
    TILE = 96;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    cx.fillStyle = '#04050a'; cx.fillRect(0, 0, 1560, 1060);
    // a synthetic country of boundary pairs, drawn by the real
    // drawFloor: grass|dirt, grass|forest, dirt|hollow, grass|plot,
    // grass|water — flipped halfway down so the edges run both ways
    const top = ['.', 'd', '.', '.', 'f', '.', 'd', 'h', '.', '.', 'p', '.', '.', '~'];
    const bot = ['d', '.', '.', 'f', '.', '.', 'h', 'd', '.', 'p', '.', '.', '~', '.'];
    MW = 14; MH = 6;
    const rows = [];
    for (let y = 0; y < 6; y++) rows.push((y < 3 ? top : bot).join(''));
    grid = rows.join('');
    camX = 0; camY = 0;
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) drawFloor(x, y, performance.now());
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, prefix + 'boundaries.png') });

  if (errors.length) { console.error('PAGE ERRORS:', errors.join(' | ')); process.exitCode = 1; }
  console.log('parade sheets written with prefix', JSON.stringify(prefix));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

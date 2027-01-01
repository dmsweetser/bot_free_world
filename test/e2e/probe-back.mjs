// Item 75 (Daniel, Jan 1, 2027): the back view on its own
// frames — heroes facing north (away), at rest, waddling, and
// mid-swing, with the gear a follower actually sees: weapon in
// hand, shield on the off arm, the Wayfarer's hood.
// Usage: node test/e2e/probe-back.mjs <repoDir> <tag>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');

const repoDir = process.argv[2] || '/home/hatch/workspace/bot_free_world';
const TAG = process.argv[3] || 'now';
const PORT = 18791, BASE = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dbPath = `/tmp/bfw-back-${TAG}.db`;
for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + s); } catch { /* fresh */ } }
const srv = spawn('node', ['server.js'], {
  cwd: repoDir,
  env: { ...process.env, PORT: String(PORT), DB: dbPath, ORIGIN: BASE },
  stdio: ['ignore', 'pipe', 'pipe'],
});
srv.stderr.on('data', (d) => process.stderr.write('[srv] ' + d));
async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch { /* not yet */ }
    await sleep(250);
  }
  throw new Error('server never came up');
}

let browser;
try {
  await waitUp();
  browser = await chromium.launch({
    executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const ctx = await browser.newContext({ viewport: { width: 1560, height: 1080 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Backstage');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  await sleep(400);
  await page.evaluate(() => { try { ws.close(); } catch { /* gone */ } S = null; });
  await sleep(300);
  const shots = path.join(repoDir, 'test/e2e/shots');
  await page.evaluate(() => {
    TILE = 150;
    cx.setTransform(DPR, 0, 0, DPR, 0, 0);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 11; x++) cx.drawImage(spr.grass[(x * 3 + y * 7) % 6], x * TILE, y * TILE, TILE, TILE);
    for (let y = 0; y < 8; y++) cx.drawImage(spr.dirt[y % 3], 5 * TILE, y * TILE, TILE, TILE);
    // BACK VIEW (fv = FV[6], facing north/away): rest, waddle,
    // mid-swing — gardener with the pot, warden with shield
    // armor, wayfarer hooded, lorekeeper bare-handed.
    const cast = [
      { cls: 'gardener', look: 'orchard-keeper', color: cloakCol(152), wd: 12, ad: 1, fv: FV[6], seed: 53 },
      { cls: 'gardener', look: 'orchard-keeper', color: cloakCol(42), wd: 12, ad: 1, fv: FV[6], seed: 17, moving: true, phase: 1.1 },
      { cls: 'gardener', look: 'orchard-keeper', color: cloakCol(222), wd: 12, ad: 1, fv: FV[6], seed: 31, swing: 0.45 },
      { cls: 'warden', look: 'thorns', color: cloakCol(4), wd: 6, ad: 4, fv: FV[6], seed: 7 },
      { cls: 'wayfarer', look: 'pathfinder', color: cloakCol(128), wd: 10, ad: 1, fv: FV[6], seed: 11, moving: true, phase: 2.4 },
      { cls: 'wayfarer', look: 'pathfinder', color: cloakCol(88), wd: 10, ad: 1, fv: FV[6], seed: 23, swing: 0.45 },
      { cls: 'lorekeeper', look: 'chronicler', color: cloakCol(272), wd: -1, ad: 0, fv: FV[6], seed: 5 },
      { cls: 'warden', look: 'thorns', color: cloakCol(96), wd: 1, ad: 2, fv: FV[6], seed: 41, swing: 0.2 },
    ];
    cast.forEach((o, i) => {
      const col = i % 4, row = (i / 4) | 0;
      drawFigure((col * 2.6 + 1.3) * TILE, (row * 3.4 + 2.9) * TILE, { scale: 1, swing: 0, ...o });
    });
  });
  await sleep(120);
  await page.screenshot({ path: path.join(shots, `back-${TAG}.png`) });
  console.log('BACK FRAMES DONE', TAG);
} finally {
  if (browser) await browser.close().catch(() => {});
  srv.kill('SIGKILL');
}

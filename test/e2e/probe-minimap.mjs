// Item 56 (Daniel, Jan 1, 2027): the minimap must not lie
// about light, and you must be able to find yourself on it.
// Frame recipe (same for before/after builds): enter the
// world, mark a wide block of country as remembered (the
// explored square a long walk leaves), set a second hero six
// tiles off, and draw the map. Before: the remembered block
// glows like light and the two markers are twins. After: only
// the true ring is bright, memory sits dim, the other hero is
// a small pale square, and YOU are gold and breathing.
//   node probe-minimap.mjs <repoDir> <tag>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');

const DIR = process.argv[2], TAG = process.argv[3] || 'after';
const PORT = 18795, BASE = `http://localhost:${PORT}`;
const DB = `/tmp/bfw-probe-minimap-${TAG}.db`;
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: DIR,
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Mapkeeper');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && S.ps && S.ps.length, null, { timeout: 10000 });
  await page.evaluate(() => {
    const me = S.ps.find((p) => p[0] === myId);
    const hx = Math.floor(me[3]), hy = Math.floor(me[4]);
    // A long walk's worth of remembered country around the hero.
    for (let y = hy - 22; y < hy + 22; y++) for (let x = hx - 22; x < hx + 22; x++) markSeenC(x, y);
    // A second hero, six tiles east — a row in the same shape
    // the wire sends ([id, name, ?, x, y]).
    S.ps.push([999, 'Other', 0, me[3] + 6, me[4] + 1]);
    mmT = 0;
    drawMinimap();
  });
  const mm = await page.$('#mm');
  await mm.screenshot({ path: `test/e2e/shots/minimap-${TAG}.png` });
  console.log('frame written; page errors:', errs.length);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

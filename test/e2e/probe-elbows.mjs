// Items 22 + 24 probe (Daniel, Jan 1, 2027): the Gardener's hat
// (worst from behind, going up) and the front-facing elbows
// through a swing. One staged Gardener with the Iron Pot in hand,
// shot from his own screen (he stands at the center): back, front
// at rest, both sides, and the front swing frame by frame.
// Usage: node probe-elbows.mjs <tag>   (shots land as
// test/e2e/shots/elbows-<tag>-*.png)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const TAG = process.argv[2] || 'x';
const PORT = 18753, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-elbows.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const spawnSrv = () => spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let srv = spawnSrv();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
const errors = [];
const CLIP = { x: 300, y: 120, width: 300, height: 380 };
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Hat Gardener');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Hat Gardener'").get();
  const pot = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('the-iron-pot', ?, NULL)").run(me.id).lastInsertRowid;
  db.prepare('UPDATE players SET weapon_item = ?, last_x = ?, last_y = ? WHERE id = ?').run(pot, 79.5, 85.5, me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(600);
  const face = async (key) => { await page.keyboard.down(key); await sleep(240); await page.keyboard.up(key); await sleep(150); };
  const shot = (name, clip) => page.screenshot({ path: `test/e2e/shots/elbows-${TAG}-${name}.png`, ...(clip ? { clip: CLIP } : {}) });
  await face('KeyW'); await shot('back'); await shot('back-full', false);
  await face('KeyS'); await shot('front-idle');
  await face('KeyA'); await shot('west');
  await face('KeyD'); await shot('east');
  await face('KeyS');
  await page.mouse.click(450, 350); // canvas focus — Space on a button is a click, not a swing
  await page.keyboard.press('Space');
  await sleep(40); await shot('swing-1');
  await sleep(70); await shot('swing-2');
  await sleep(90); await shot('swing-3');
  await sleep(160); await shot('swing-4');
  console.log('page errors:', JSON.stringify(errors));
  console.log('ELBOWS PROBE DONE', TAG);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

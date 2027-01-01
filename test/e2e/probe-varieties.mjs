// Item 48, stage A probe: varieties you can SEE. A plot is staged
// (the probe-water pattern) with grown plantings of named sorts
// across all three kinds — Duke and Chandler blueberries, a
// half-high Northblue, White and Scarlet oaks, Susan and Aster
// beds — and the world and the garden sheet are framed. The
// sheet must NAME each sort; the world must show blue fruit on
// the berry rows. Frames: varieties-world.png, varieties-sheet.png.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const shots = path.join(here, 'shots');
fs.mkdirSync(shots, { recursive: true });
const require2 = createRequire(path.join(process.env.HOME, 'workspace/survival-game/tests/node_modules', 'noop.js'));
const { chromium } = require2('playwright-core');
const Database = require2(path.join(repo, 'node_modules', 'better-sqlite3'));
const EXE = path.join(process.env.HOME, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');

const PORT = 3427;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-varieties.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv = null;
function spawnSrv() {
  return spawn('node', ['server.js'], {
    cwd: repo,
    env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
async function waitUp() {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch { /* not yet */ } await sleep(250); }
  throw new Error('server did not come up');
}

let browser;
try {
  srv = spawnSrv();
  await waitUp();
  browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Orchard Keeper');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null, null, { timeout: 10000 });

  const db = new Database(DB);
  const me = db.prepare('SELECT id FROM players WHERE name = ?').get('Orchard Keeper');
  const plot = db.prepare('SELECT * FROM plots WHERE plot_id NOT IN (SELECT plot_id FROM homesteads) ORDER BY plot_id LIMIT 1').get();
  db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
  const now = Date.now();
  const plant = (i, type, variety, wleftMs) => {
    const x = plot.x + (i % 5), y = plot.y + Math.floor(i / 5);
    db.prepare('INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at, variety) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, 34560000000, ?, ?, ?, ?)')
      .run(plot.plot_id, x, y, type, now - 400 * 86400000, now, me.id, now, now + wleftMs, now - 400 * 86400000, variety);
  };
  plant(0, 'garden', 0, 20 * 3600000);    // Duke blueberries
  plant(1, 'garden', 27, 20 * 3600000);   // Chandler (name 5, palette 2)
  plant(2, 'garden', 41, -1000);          // Northblue half-high (name 8, palette 1), dry
  plant(3, 'sapling', 0, 20 * 3600000);   // White Oak
  plant(4, 'sapling', 21, 20 * 3600000);  // Scarlet Oak, ember palette
  plant(5, 'flowers', 7, 20 * 3600000);   // Black-Eyed Susan, gold palette
  plant(6, 'flowers', 21, -1000);         // New England Aster, violet palette, dry
  plant(7, 'garden', 3, 20 * 3600000);    // Duke again, lightest palette
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 0.5, plot.y + 3.5, me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  await waitUp();
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(700);
  await page.screenshot({ path: path.join(shots, 'varieties-world.png') });
  await page.keyboard.press('e');
  await sleep(700);
  const tags = await page.evaluate(() => [...document.querySelectorAll('#gGrid .gsq')].map((s) => s.textContent));
  const all = tags.join(' | ');
  console.log('sheet tags:', all.slice(0, 400));
  for (const name of ['Duke blueberries', 'Chandler blueberries', 'Northblue blueberries', 'White Oak', 'Scarlet Oak', 'Black-Eyed Susan', 'New England Aster']) {
    ok(all.includes(name), 'the sheet names ' + name);
  }
  const el = await page.$('#gardenCard');
  await el.screenshot({ path: path.join(shots, 'varieties-sheet.png') });
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await ctx.close();
} finally {
  if (browser) await browser.close();
  if (srv) srv.kill();
}
console.log(failures ? `PROBE-VARIETIES: ${failures} FAILURES` : 'PROBE-VARIETIES: all checks pass');
process.exit(failures ? 1 : 0);

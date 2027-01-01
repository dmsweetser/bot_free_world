// Item 50 probe (Daniel, Jan 1, 2027): the garden sheet's
// per-plot text must fit WHOLE — the longest variety name with
// a provenance line and a watering line together, phone width
// first. Stages the worst real case in the shipped list: a Wild
// Lowbush blueberry row (the longest cultivar name), grown,
// produce waiting, deep drink, and a giver — 'from a seed given
// by LittlePilgrim' (a name the live world now holds) — beside a
// plain Duke row and a gifted New England Aster. Asserts no
// square's content is clipped and frames the sheet.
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
const MODE = process.argv[2] || 'after';

const PORT = 3431;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-gardentext.db';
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Texter');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null, null, { timeout: 10000 });

  const db = new Database(DB);
  const me = db.prepare('SELECT id FROM players WHERE name = ?').get('Texter');
  const plot = db.prepare('SELECT * FROM plots WHERE plot_id NOT IN (SELECT plot_id FROM homesteads) ORDER BY plot_id LIMIT 1').get();
  db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
  const now = Date.now();
  const DAY = 86400000;
  const plant = (i, type, variety, wleftMs, giftFrom, yieldAgoMs) => {
    const x = plot.x + (i % 5), y = plot.y + Math.floor(i / 5);
    db.prepare('INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at, variety, gift_from) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, 34560000000, ?, ?, ?, ?, ?)')
      .run(plot.plot_id, x, y, type, now - 400 * DAY, now, me.id, now, now + wleftMs, now - yieldAgoMs, variety, giftFrom);
  };
  plant(0, 'garden', 57, 24 * 3600000, 'LittlePilgrim', 10 * DAY); // Wild Lowbush, grown, produce waiting, deep drink, gifted — the whole stack
  plant(1, 'garden', 2, 13 * 3600000, null, 10 * DAY);              // Duke, plain
  plant(2, 'flowers', 21, -1000, 'LittlePilgrim', 10 * DAY);        // New England Aster, dry, gifted
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 0.5, plot.y + 3.5, me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  await waitUp();
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(700);
  await page.keyboard.press('e');
  await sleep(900);
  const clip = await page.evaluate(() => [...document.querySelectorAll('#gGrid .gsq')].slice(0, 5).map((d) => ({
    text: d.textContent.replace(/\s+/g, ' ').trim().slice(0, 110),
    clipped: d.scrollHeight > d.clientHeight + 1,
    h: d.clientHeight, sh: d.scrollHeight,
  })));
  for (const c of clip) console.log('  square:', JSON.stringify(c));
  const worst = clip[0];
  ok(worst && /Wild Lowbush/.test(worst.text), 'the worst-case square names the Wild Lowbush');
  ok(worst && /LittlePilgrim/.test(worst.text), 'its provenance line is in the text');
  ok(worst && !worst.clipped, 'the worst-case square shows its whole text — nothing clipped');
  ok(clip.every((c) => !c.clipped), 'no square in the row clips its text');
  const el = await page.$('#gardenCard');
  await el.screenshot({ path: path.join(shots, `gardentext-${MODE}-phone.png`) });
  await page.setViewportSize({ width: 1100, height: 800 });
  await sleep(400);
  await el.screenshot({ path: path.join(shots, `gardentext-${MODE}-desktop.png`) });
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  await ctx.close();
} finally {
  if (browser) await browser.close();
  if (srv) srv.kill();
}
console.log(failures ? `PROBE-GARDENTEXT (${MODE}): ${failures} FAILURES` : `PROBE-GARDENTEXT (${MODE}): all checks pass`);
process.exit(failures ? 1 : 0);

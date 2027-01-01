// Item 35 probe (Daniel, Jan 1, 2027): plant in the wild, release
// it, walk away, come back — nothing there, and the measure has
// room again. Drives the real Use path and reads the prompts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18777, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-release.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const spawnSrv = () => spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let srv = spawnSrv();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, label) => console.log((cond ? 'PASS' : 'FAIL') + '  ' + label);
let browser;
const errors = [];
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
  await page.fill('#nm', 'Release Gardener');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);
  // Give acorns, and stage the hero on open wild ground south of town.
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Release Gardener'").get();
  db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?) ON CONFLICT(player_id, item) DO UPDATE SET qty = excluded.qty').run(me.id, 'sapling', 3);
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(60.5, 100.5, me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(600);
  const prompt = () => page.evaluate(() => { const p = document.getElementById('prompt'); return p ? p.textContent : ''; });
  const notes = () => page.evaluate(() => document.getElementById('note').textContent);
  // Plant in the wild (the seed in hand is the acorn by default).
  await page.keyboard.press('e');
  await sleep(800);
  let db2 = new Database(DB, { readonly: true });
  let wild = db2.prepare('SELECT * FROM plantings WHERE plot_id = -1').all();
  ok(wild.length === 1, 'a wild planting stands (found: ' + wild.length + ')');
  const spot = wild[0];
  db2.close();
  await sleep(400);
  // A fresh planting is thirsty (its damp-soil drink is short), so
  // the first offer is Water — the plant's need leads. One deep
  // drink, and the Release offer stands in its place.
  const p0 = await prompt();
  ok(/Water the wild sapling/.test(p0), 'a fresh wild planting first asks for water: ' + p0.trim());
  await page.keyboard.press('e');
  await sleep(600);
  const p1 = await prompt();
  ok(/Release your wild sapling — it will be gone for good/.test(p1), 'the prompt label carries the consequence: ' + p1.trim());
  // First Use on the release arms it; the plant stays.
  await page.keyboard.press('e');
  await sleep(500);
  db2 = new Database(DB, { readonly: true });
  ok(!!db2.prepare('SELECT id FROM plantings WHERE id = ?').get(spot.id), 'after the first Use the planting still stands (armed only)');
  db2.close();
  const p2 = await prompt();
  ok(/Use again/.test(p2), 'the armed prompt asks for the second Use: ' + p2.trim());
  // The letting-go Use: gone.
  await page.keyboard.press('e');
  await sleep(600);
  db2 = new Database(DB, { readonly: true });
  const gone = !db2.prepare('SELECT id FROM plantings WHERE id = ?').get(spot.id);
  const count = db2.prepare('SELECT COUNT(*) AS n FROM plantings WHERE plot_id = -1 AND planter_id = ?').get(me.id).n;
  db2.close();
  ok(gone, 'after the second Use the planting is GONE from the world');
  ok(count === 0, 'the measure has room again (wild count: ' + count + ')');
  const n = await notes();
  ok(/is gone/.test(n), 'the deed answers in plain words: ' + n.trim());
  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join(' | ') : 'no page errors');
} catch (e) {
  console.log('PROBE ERROR', e.message);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

// Item 62 (Daniel, Jan 1, 2027): when a hit lands on your hero,
// the game tells you with your eyes and ears — a red edge flare
// (harder hits flare harder) and an alert sound, one per instant
// even under a pack. This probe stages a hero beside the Goblin
// Warrens' lair (the probe-heal method: the lair's true spot from
// a throwaway factory boot, the hero DB-staged beside it between
// boots), takes real bites, counts the alert calls against the
// hp drops, and catches a frame mid-flare.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const require2 = createRequire('/home/hatch/workspace/bot_free_world/test/e2e/x.js');
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18785, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-hurt.db';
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Bitten');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  ok((await page.evaluate(() => typeof Snd.hurt)) === 'function', 'the alert sound exists in the Snd system (toggle/volume ride its master gain)');

  // Stage the hero beside the lair between boots.
  const { startTestServer } = require2('/home/hatch/workspace/bot_free_world/test/helper.js');
  const scratch = await startTestServer({ dbPath: '/tmp/bfw-hurt-geo.db' });
  const warrens = scratch.handle.internals.zones().find((z) => z.name === 'Goblin Warrens');
  const lair = { x: warrens.lair.x, y: warrens.lair.y };
  scratch.handle.close();
  for (const f of ['/tmp/bfw-hurt-geo.db', '/tmp/bfw-hurt-geo.db-wal', '/tmp/bfw-hurt-geo.db-shm']) { try { fs.unlinkSync(f); } catch {} }
  srv.kill(); await sleep(400);
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Bitten'").get();
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(lair.x + 0.5, lair.y + 1.5, me.id);
  db.close();
  srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  // Counters go in BEFORE the resume click, so no bite is missed:
  // an in-page watcher at frame rate counts hp drops and flare
  // peaks (the probe's own round-trips are too slow to trust).
  await page.evaluate(() => {
    window.__hurtN = 0; window.__drops = 0; window.__maxOp = 0; window.__lastHp = null; window.__hpMin = 999;
    const oh = Snd.hurt; Snd.hurt = (b) => { window.__hurtN++; oh(b); };
    setInterval(() => {
      if (typeof S === 'undefined' || !S || !S.me) return;
      const op = parseFloat(getComputedStyle(document.getElementById('hurt')).opacity || '0');
      if (op > window.__maxOp) window.__maxOp = op;
      if (window.__lastHp !== null && S.me.hp < window.__lastHp) window.__drops++;
      if (S.me.hp > 0) { window.__lastHp = S.me.hp; if (S.me.hp < window.__hpMin) window.__hpMin = S.me.hp; }
    }, 16);
  });
  if (await page.isVisible('#ent')) await page.click('#ent');
  await page.waitForFunction(() => document.getElementById('game').hidden === false && typeof myPos !== 'undefined' && myPos, null, { timeout: 15000 });
  let shot = false, maxOp = 0, hurtN = 0, drops = 0, hpMin = 999;
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) {
    const s = await page.evaluate(() => {
      const op = parseFloat(getComputedStyle(document.getElementById('hurt')).opacity || '0');
      const dEl = document.getElementById('death');
      const dead = dEl && getComputedStyle(dEl).display !== 'none' && dEl.offsetParent !== null;
      return { op, hurtN: window.__hurtN, drops: window.__drops, maxOp: window.__maxOp, hpMin: window.__hpMin, dead };
    });
    maxOp = Math.max(maxOp, s.maxOp); hurtN = s.hurtN; drops = s.drops; hpMin = s.hpMin;
    if (!shot && s.op > 0.25) { await page.screenshot({ path: 'test/e2e/shots/hurt-flare-phone.png' }); shot = true; }
    if (s.dead || drops >= 3) break;
    await sleep(60);
  }
  ok(drops >= 1, `real bites landed (hp drops seen: ${drops}, lowest hp ${hpMin})`);
  ok(hurtN >= 1, `the alert sounded (${hurtN} call(s) for ${drops} drop(s))`);
  ok(hurtN <= drops, 'never more alerts than instants — no machine-gun');
  ok(maxOp > 0.3, `the edge flare burned (peak opacity ${maxOp.toFixed(2)})`);
  ok(shot, 'a frame was caught mid-flare (hurt-flare-phone.png)');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
} finally {
  if (browser) await browser.close();
  srv.kill();
}
console.log('PROBE-HURT DONE');

// Item 60 (Daniel, Jan 1, 2027): boons say what they actually
// do. Frame: the level-up choice with its technical lines under
// the poetry, and the guide's boon appendix fetched from /boons.
// The hero's pending level is staged in the DB between boots
// (players.pending_levels), the probe-heal pattern.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18791, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-boon.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const boot = () => spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let srv = boot();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, label) => console.log((cond ? 'PASS' : 'FAIL') + '  ' + label);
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
  await page.fill('#nm', 'Boonsmith');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  srv.kill(); await sleep(400);
  const db = new Database(DB);
  // Item 69 left the gardener's level-2 rung bare (its boons did
  // nothing and were removed), so stage the hero at level 5 —
  // the pending choice is then level 6's, a rung that holds a
  // true pair with figures to show.
  db.prepare("UPDATE players SET level = 5, pending_levels = 1 WHERE name = 'Boonsmith'").run();
  db.close();
  srv = boot();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  if (await page.isVisible('#ent')) await page.click('#ent');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && S.me.pb, null, { timeout: 15000 });
  await page.click('#hudBtn');
  await sleep(600);
  const boxText = await page.evaluate(() => document.getElementById('boonBox').textContent.replace(/\s+/g, ' '));
  console.log('boonBox:', boxText.slice(0, 320));
  ok(/In plain figures:/.test(boxText), 'the level-up choice carries its technicals in the panel');
  await page.screenshot({ path: 'test/e2e/shots/boon-choice-phone.png' });
  // The guide appendix (inside the Menu tab's manual now).
  await page.click('#tabMenu');
  await page.waitForFunction(() => document.getElementById('boonGuide').textContent.includes('In plain figures:'), null, { timeout: 8000 }).catch(() => {});
  const guide = await page.evaluate(() => document.getElementById('boonGuide').textContent.replace(/\s+/g, ' ').slice(0, 200));
  console.log('guide:', guide);
  ok(/In plain figures:/.test(guide), 'the guide appendix renders specs from /boons');
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join('; ') : ''));
} finally {
  if (browser) await browser.close();
  srv.kill();
}
console.log('PROBE-BOON DONE');

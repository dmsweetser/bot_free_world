// Item 70 (Daniel, Jan 1, 2027): the character panel's boon
// list must be compact and bounded — your boons, short lines,
// a region that scrolls within itself. Usage:
//   node probe-boonpanel.mjs <repoDir> <tag>
// Boots that tree's server, registers a hero, stages a dozen
// earned boons between boots, opens the panel, frames it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const DIR = process.argv[2], TAG = process.argv[3] || 'after';
const PORT = 18793, BASE = `http://localhost:${PORT}`;
const DB = `/tmp/bfw-probe-boonpanel-${TAG}.db`;
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const boot = () => spawn('node', ['server.js'], {
  cwd: DIR,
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
  await page.fill('#nm', 'Manyboons');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  srv.kill(); await sleep(400);
  const db = new Database(DB);
  const boons = ['seed-sense', 'the-tending-hand', 'deep-roots', 'roads-end', 'star-sight', 'wayfinders-eye', 'sure-shot', 'long-strides', 'master-of-roads', 'briar-swing', 'patrol-step', 'lantern-keeper'];
  db.prepare("UPDATE players SET boons = ?, level = 13 WHERE name = 'Manyboons'").run(JSON.stringify(boons));
  db.close();
  srv = boot();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  if (await page.isVisible('#ent')) await page.click('#ent');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && S.me.bs && S.me.bs.length === 12, null, { timeout: 15000 });
  await page.click('#hudBtn');
  await sleep(700);
  const facts = await page.evaluate(() => {
    const stats = document.getElementById('hudStats');
    const panel = document.getElementById('hudPanel');
    return { statsH: stats.scrollHeight, panelH: panel.getBoundingClientRect().height, text: stats.textContent.replace(/\s+/g, ' ').slice(0, 400) };
  });
  console.log('hudStats scrollHeight:', facts.statsH, '| panel height:', Math.round(facts.panelH));
  console.log('stats text:', facts.text);
  await page.screenshot({ path: `test/e2e/shots/boonpanel-${TAG}-phone.png` });
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs[0] : ''));
} finally {
  if (browser) await browser.close();
  srv.kill();
}

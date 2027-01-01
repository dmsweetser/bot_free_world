// Item 46 probe (Daniel, Jan 1, 2027): graceful updates, end to
// end. A hero stands in the world; the update is triggered the
// way the deploy triggers it (credential from the environment,
// called from outside the game); the hero must be TOLD (banner,
// world's voice), the world must HOLD STILL (the state feed's own
// telling of her position never moves), and when the server is
// replaced she must land back where she stood, in the world,
// without touching anything. The unannounced case (server simply
// killed, no trigger) must recover the same way. Local only.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { createRequire } = await import('node:module');
const require2 = createRequire(process.env.HOME + '/workspace/survival-game/tests/node_modules/noop.js');
const { chromium } = require2('playwright-core');
const REPO = process.env.HOME + '/workspace/bot_free_world';
const PORT = 3431;
const BASE = 'http://localhost:' + PORT;
const DB = '/tmp/bfw-update.db';
const TOKEN = 'probe-token-46';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (c, l) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + l); if (!c) failures++; };
function spawnSrv() {
  return spawn('node', ['server.js'], { cwd: REPO, env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000', UPDATE_TOKEN: TOKEN }, stdio: ['ignore', 'pipe', 'pipe'] });
}
async function waitUp() { for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch {} await sleep(250); } throw new Error('server did not come up'); }
let srv = spawnSrv();
await waitUp();
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Renewed Ruth');
  await page.click('.clscard[data-cls="wayfarer"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && typeof myPos !== 'undefined' && myPos, null, { timeout: 10000 });
  const feedPos = () => page.evaluate(() => { const me = S.ps.find((p) => p[0] === myId); return me ? { x: me[3], y: me[4] } : null; });
  await sleep(500);
  const before = await feedPos();
  ok(!!before, 'hero stands in the world at ' + JSON.stringify(before));

  // The door, from the outside, without and with wrong words.
  const noTok = await fetch(BASE + '/internal/update', { method: 'POST' });
  ok(noTok.status === 404, 'trigger without the credential: 404 (the door does not exist)');
  const wrongTok = await fetch(BASE + '/internal/update', { method: 'POST', headers: { 'x-update-token': 'nope' } });
  ok(wrongTok.status === 404, 'trigger with a wrong credential: 404');

  // The deploy's call.
  const t0 = Date.now();
  const trig = await fetch(BASE + '/internal/update', { method: 'POST', headers: { 'x-update-token': TOKEN } });
  ok(trig.status === 200, 'trigger with the credential: 200');
  await page.waitForFunction(() => !document.getElementById('updateBanner').hidden, null, { timeout: 5000 });
  const bannerText = await page.evaluate(() => document.getElementById('updateBanner').textContent);
  ok(/being renewed/.test(bannerText), 'the hero is told, in the world\'s voice: "' + bannerText.trim().slice(0, 60) + '…"');
  await page.screenshot({ path: 'test/e2e/shots/update-banner.png' });
  // The freeze, by the state feed's own telling: hold a direction;
  // her position in the feed must not move.
  await page.keyboard.down('KeyD');
  await sleep(1300);
  await page.keyboard.up('KeyD');
  const during = await feedPos();
  ok(during && Math.abs(during.x - before.x) < 0.01 && Math.abs(during.y - before.y) < 0.01,
    `the world holds still (feed position ${JSON.stringify(before)} -> ${JSON.stringify(during)})`);

  // The deploy proceeds: the old world goes away; a new one comes.
  const tokenBefore = await page.evaluate(() => sessionStorage.getItem('bfwResume'));
  srv.kill('SIGTERM');
  await sleep(5000); // the build's minute, in miniature
  srv = spawnSrv();
  await waitUp();
  // She resets herself: the page reloads and the bridge lands her back.
  // The witness is the resume token itself: a real reload spends the
  // bridge and the new world issues a fresh one — the old page's
  // token can never change.
  await page.waitForFunction((tok) => typeof S !== 'undefined' && S && S.me && !document.getElementById('game').hidden
    && sessionStorage.getItem('bfwResume') && sessionStorage.getItem('bfwResume') !== tok, tokenBefore, { timeout: 30000 });
  ok(true, 'the page truly reloaded (the resume bridge was spent and re-issued)');
  const after = await feedPos();
  await sleep(1500); // let any restart flutter settle before judging the notice
  const bannerGone = await page.evaluate(() => document.getElementById('updateBanner').hidden);
  ok(!!after && Math.abs(after.x - before.x) < 2 && Math.abs(after.y - before.y) < 2,
    `she lands back where she stood (${JSON.stringify(before)} -> ${JSON.stringify(after)})`);
  ok(bannerGone, 'the notice is gone once she is playing again');
  console.log('NOTE  announced courtesy, trigger to playing again (with a 5s stand-in for the build): ' + Math.round((Date.now() - t0) / 1000) + 's');

  // The unannounced case: the world simply vanishes (a crash).
  await sleep(500);
  const before2 = await feedPos();
  const tokenBefore2 = await page.evaluate(() => sessionStorage.getItem('bfwResume'));
  srv.kill('SIGKILL');
  await sleep(4000);
  srv = spawnSrv();
  await waitUp();
  await page.waitForFunction((tok) => typeof S !== 'undefined' && S && S.me && !document.getElementById('game').hidden
    && sessionStorage.getItem('bfwResume') && sessionStorage.getItem('bfwResume') !== tok, tokenBefore2, { timeout: 30000 });
  ok(true, 'unannounced: the page truly reloaded onto the new world');
  const after2 = await feedPos();
  ok(!!after2 && Math.abs(after2.x - before2.x) < 2 && Math.abs(after2.y - before2.y) < 2,
    `unannounced restart: she still lands back where she stood (${JSON.stringify(before2)} -> ${JSON.stringify(after2)})`);
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
  console.log(failures ? `PROBE-UPDATE: ${failures} FAILURES` : 'PROBE-UPDATE: all checks passed');
} finally {
  if (browser) await browser.close();
  if (srv) srv.kill('SIGTERM');
}
process.exit(failures ? 1 : 0);

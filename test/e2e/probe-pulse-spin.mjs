// Item 33, the pulse half (Daniel, Jan 1, 2027): the presence
// pulse has no button, so while its ceremony is in flight the ask
// itself carries the spinner — the player sees the Vale working,
// never a dead wait.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');

const PORT = 18773, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-pulsespin.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '2500' },
  stdio: 'ignore',
});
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
  await page.fill('#nm', 'Pulse Hero');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  // Make the pulse's ceremony SLOW, so the in-flight state can be seen.
  await page.evaluate(() => {
    const real = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = async (...a) => { await new Promise((r) => setTimeout(r, 2000)); return real(...a); };
  });
  let sawSpin = false, sawText = '';
  for (let i = 0; i < 40 && !sawSpin; i++) {
    await sleep(200);
    const html = await page.evaluate(() => document.getElementById('note').innerHTML);
    if (/spinring/.test(html)) { sawSpin = true; sawText = await page.evaluate(() => document.getElementById('note').textContent); }
  }
  ok(sawSpin, 'while the pulse ceremony is in flight, the ask carries the spinner: ' + sawText.trim());
  await page.screenshot({ path: '/tmp/bfw-pulse-spin.png' });
  // And it resolves to the confirmation, spinner gone.
  let confirmed = false;
  for (let i = 0; i < 30 && !confirmed; i++) {
    await sleep(250);
    const txt = await page.evaluate(() => document.getElementById('note').textContent);
    if (/Presence confirmed/.test(txt)) confirmed = true;
  }
  ok(confirmed, 'the pulse resolves to its confirmation');
  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join(' | ') : 'no page errors');
} catch (e) {
  console.log('PROBE ERROR', e.message);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

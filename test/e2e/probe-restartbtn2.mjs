// Probe 2: the Start over flow as a THUMB does it — touch-drag the
// menu card until the button is on screen, tap its real coordinates,
// then the same for the confirmation. No selector-magic scrolling.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3458;
const DB = '/tmp/bfw-btn2.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: `http://localhost:${PORT}`, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await new Promise((res) => { srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }); setTimeout(res, 6000); });

const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36 EdgA/126.0' });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto(`http://localhost:${PORT}/`);
await page.waitForSelector('#nm', { timeout: 10000 });
await page.fill('#nm', 'Thumb Tester');
await page.click('.clscard[data-cls="gardener"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
await page.tap('#hudBtn');
await page.tap('#tabMenu');
await sleep(500);

// The Start over button stands in the Menu tab's actions, at the
// top — a thumb should find it with few or no swipes now (the
// manual scrolls below the actions, not over them). The swipe
// machinery stays: it proves the button is reachable by thumb
// alone, however far down it sits.
async function swipeUp() {
  await page.touchscreen.tap(206, 450); // settle (harmless tap on card text)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 206, y: 650, id: 1 }] });
  for (let y = 650; y >= 250; y -= 80) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 206, y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(350);
}
async function btnSpot(id) {
  return page.evaluate((bid) => {
    const b = document.getElementById(bid);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const el = document.elementFromPoint(cx, cy);
    return { cx: Math.round(cx), cy: Math.round(cy), onScreen: cy > 0 && cy < innerHeight, hit: el === b, hitWhat: el ? (el.id || el.tagName) : 'none' };
  }, id);
}
let spot = null;
for (let i = 0; i < 14; i++) {
  spot = await btnSpot('restartBtn');
  if (spot && spot.onScreen) break;
  await swipeUp();
}
console.log('restartBtn after thumb scrolls:', JSON.stringify(spot));
if (spot && spot.onScreen) {
  await page.touchscreen.tap(spot.cx, spot.cy);
  await sleep(700);
  let yes = null;
  for (let i = 0; i < 6; i++) {
    yes = await btnSpot('restartYes');
    if (yes && yes.onScreen) break;
    await swipeUp();
    yes = await btnSpot('restartYes');
    if (yes && yes.onScreen) break;
  }
  console.log('restartYes spot:', JSON.stringify(yes));
  if (yes && yes.onScreen) {
    await page.touchscreen.tap(yes.cx, yes.cy);
    await sleep(1500);
    const state = await page.evaluate(() => ({
      gateVisible: !document.getElementById('gate').hidden,
      gameVisible: !document.getElementById('game').hidden,
      regText: document.getElementById('reg').textContent,
      err: document.getElementById('err').textContent,
    }));
    console.log('AFTER YES TAP:', JSON.stringify(state));
  }
}
await page.screenshot({ path: 'test/e2e/shots/probe-restart-thumb.png' });
console.log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
srv.kill();
process.exit(0);

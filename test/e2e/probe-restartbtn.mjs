// Probe: the Start over BUTTON as a player meets it — phone viewport,
// real taps, console watched. Where does the click land, and does the
// confirmation ever become visible?
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3457;
const DB = '/tmp/bfw-btn.db';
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
await page.fill('#nm', 'Button Tester');
await page.click('.clscard[data-cls="gardener"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
console.log('entered the world');

// Open the menu the way a player does: ⋯, then the Menu tab.
await page.tap('#hudBtn');
await page.tap('#tabMenu');
await sleep(600);
const menuState = await page.evaluate(() => {
  const card = document.getElementById('menuCard');
  const box = document.getElementById('restartBox');
  const btn = document.getElementById('restartBtn');
  const ms = document.getElementById('manualScroll');
  return {
    menuShown: !!card && getComputedStyle(card).display !== 'none',
    boxExists: !!box, boxHTML: box ? box.innerHTML.slice(0, 120) : '',
    btnExists: !!btn, btnText: btn ? btn.textContent : '',
    manualScrollable: ms ? { sh: ms.scrollHeight, ch: ms.clientHeight } : null,
  };
});
console.log('MENU:', JSON.stringify(menuState, null, 1));

// Where is the button, geometrically? Is it inside the visible panel?
const geo = await page.evaluate(() => {
  const btn = document.getElementById('restartBtn');
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return { rect: { x: r.x, y: r.y, w: r.width, h: r.height }, viewport: { w: innerWidth, h: innerHeight },
    atPoint: el ? (el.id || el.tagName + '.' + el.className) : 'none', isBtn: el === btn };
});
console.log('BUTTON GEOMETRY:', JSON.stringify(geo));

// Tap it like a thumb would.
await page.tap('#restartBtn').catch((e) => console.log('tap failed:', e.message.split('\n')[0]));
await sleep(700);
const after = await page.evaluate(() => {
  const box = document.getElementById('restartBox');
  const yes = document.getElementById('restartYes');
  let yesGeo = null;
  if (yes) {
    const r = yes.getBoundingClientRect();
    const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    yesGeo = { rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }, atPoint: el ? (el.id || el.tagName) : 'none', isYes: el === yes };
  }
  return { boxText: box ? box.textContent.replace(/\s+/g, ' ').trim().slice(0, 160) : '', yesExists: !!yes, yesGeo };
});
console.log('AFTER TAP:', JSON.stringify(after, null, 1));
await page.screenshot({ path: 'test/e2e/shots/probe-restart-after-tap.png' });
console.log('CONSOLE/PAGE ERRORS:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
srv.kill();
process.exit(0);

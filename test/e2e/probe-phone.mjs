// The phone's eye view: Daniel plays on Android — so look at the
// game the size his hand holds it. Gate, green, board, pack, and
// the field guide at 412x915 with touch. Local world only.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const PORT = 3471;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-phone.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 EdgA/120.0.0.0' });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.waitForSelector('#nm', { timeout: 10000 });
await sleep(500);
await page.screenshot({ path: path.join(shots, 'phone-gate.png') });
await page.fill('#nm', 'Phone Walker');
await page.click('.clscard[data-cls="gardener"]');
await page.screenshot({ path: path.join(shots, 'phone-gate-class.png') });
await page.tap('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
await sleep(400);
await page.screenshot({ path: path.join(shots, 'phone-welcome.png') });
if (await page.isVisible('#start')) await page.tap('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
await sleep(600);
await page.screenshot({ path: path.join(shots, 'phone-green.png') });
// Standing and pack together behind the ⋯, at phone size.
await page.tap('#hudBtn');
await page.waitForSelector('#hudPanel.open', { state: 'visible', timeout: 8000 }).catch(() => {});
await sleep(500);
await page.screenshot({ path: path.join(shots, 'phone-pack.png') });
await page.tap('#hudX').catch(() => {});
// The guide at phone size (the Menu tab of the ⋯ panel now).
await page.tap('#hudBtn');
await page.tap('#tabMenu');
await page.waitForSelector('#menuCard', { state: 'visible', timeout: 8000 });
await sleep(500);
await page.screenshot({ path: path.join(shots, 'phone-guide.png') });
await browser.close();
srv.kill();
console.log('PHONE TOUR DONE');
process.exit(0);

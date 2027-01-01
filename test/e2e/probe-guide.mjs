// Probe: the field guide after the show-don't-tell pass — register,
// open the menu, screenshot the guide's face.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3465;
const DB = '/tmp/bfw-guide.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: `http://localhost:${PORT}`, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await new Promise((res) => { srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }); setTimeout(res, 6000); });
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1150 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(`http://localhost:${PORT}/`);
await page.waitForSelector('#nm', { timeout: 10000 });
await page.fill('#nm', 'Guide Reader');
await page.click('.clscard[data-cls="gardener"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
await page.click('#hudBtn');
await page.click('#tabMenu');
await page.waitForSelector('#menuCard', { state: 'visible', timeout: 8000 });
await sleep(500);
await page.screenshot({ path: 'test/e2e/shots/guide-after.png' });
await browser.close();
srv.kill();
process.exit(0);

// Probe: the doubled Vale — enter, stand on the green, then look at
// Boulderback's new hill in the far east, and the Warrens' edge.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3461;
const DB = '/tmp/bfw-v3.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: `http://localhost:${PORT}`, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await new Promise((res) => { srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }); setTimeout(res, 6000); });
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(`http://localhost:${PORT}/`);
await page.waitForSelector('#nm', { timeout: 10000 });
await page.fill('#nm', 'V3 Scout');
await page.click('.clscard[data-cls="wayfarer"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
const dims = await page.evaluate(() => ({ mw: MW, mh: MH, me: [S.me.x ?? null], tn: S.me.tn }));
console.log('WORLD:', JSON.stringify(dims), 'map', dims.mw + 'x' + dims.mh);
await sleep(600);
await page.screenshot({ path: 'test/e2e/shots/v3-green.png' });
// Stand before Boulderback's lair (139, 81) — walk the last steps via debug teleport through movement keys is slow;
// use the client's own click-to-move target far east in chunks.
async function walkEast(targetX) {
  for (let i = 0; i < 40; i++) {
    const x = await page.evaluate(() => { const me = S.ps.find((q) => q[0] === myId); return me ? me[3] : 0; });
    if (x >= targetX) break;
    await page.keyboard.down('ArrowRight');
    await sleep(900);
    await page.keyboard.up('ArrowRight');
    await sleep(120);
  }
}
await walkEast(120);
await sleep(800);
await page.screenshot({ path: 'test/e2e/shots/v3-east.png' });
const posNow = await page.evaluate(() => { const me = S.ps.find((q) => q[0] === myId); return me ? [me[3], me[4]] : null; });
console.log('scout stands at', JSON.stringify(posNow), 'zone:', await page.evaluate(() => S.me.zn));
await browser.close();
srv.kill();
process.exit(0);

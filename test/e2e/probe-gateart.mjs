// Item 25 probe (Daniel, Jan 1, 2027): the landing page's river.
// Shoot the gate scene alone at desktop and phone widths — no
// registration, the gate is the front door.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');

const PORT = 18755, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-gateart.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  for (const [tag, w, h] of [['desktop', 900, 700], ['phone', 412, 915]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(BASE + '/');
    await sleep(1200); // let the gate painter run a few frames
    const el = await page.$('#gateArt');
    await el.screenshot({ path: `test/e2e/shots/gateart-${tag}.png` });
    console.log(tag, 'errors:', JSON.stringify(errors));
    await ctx.close();
  }
  console.log('GATEART PROBE DONE');
} finally {
  if (browser) await browser.close();
  srv.kill();
}

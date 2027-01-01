// The presence pulse, met face-on: boot with a 20-second pulse
// interval, enter, and wait for the Vale to ask its question —
// the one interruption every player meets every five minutes.
// What does it look like? Local world only.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const PORT = 3472;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-pulse.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '20000' },
  stdio: 'pipe',
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.fill('#nm', 'Pulse Walker');
await page.click('.clscard[data-cls="lorekeeper"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
console.log('entered; waiting for the pulse…');
// The pulse's face is the note line — watch it, and the note
// history with it (the ceremony itself is the OS's own dialog,
// which the virtual authenticator answers in about a second).
await page.evaluate(() => {
  window.__notes = [];
  const n = document.getElementById('note');
  if (n) new MutationObserver(() => window.__notes.push(n.textContent)).observe(n, { childList: true, characterData: true, subtree: true });
});
const seen = await page.waitForFunction(() => (window.__notes || []).some((t) => /still here/.test(t)), null, { timeout: 45000 }).then(() => true).catch(() => false);
console.log('pulse ask seen in the note line:', seen);
await page.screenshot({ path: path.join(shots, 'pulse-ask.png') });
await sleep(2500);
const hist = await page.evaluate(() => window.__notes || []);
console.log('note history:', JSON.stringify(hist.slice(-4)));
await browser.close();
srv.kill();
console.log('PULSE PROBE DONE');
process.exit(0);

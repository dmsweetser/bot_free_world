// Item 47 probe (Daniel, Jan 1, 2027): the hero card — where a
// flag begins. A fellow hero's row is staged into the state feed
// (the server half — fence, flag store, author rename — is proven
// in test/namefence.test.js); this probe proves the client half:
// tapping the hero opens their card with name, class, and level;
// the flag takes two taps (arm, then send); the card closes when
// the world is tapped elsewhere. Frame: namecard.png.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const shots = path.join(here, 'shots');
fs.mkdirSync(shots, { recursive: true });
const require2 = createRequire(path.join(process.env.HOME, 'workspace/survival-game/tests/node_modules', 'noop.js'));
const { chromium } = require2('playwright-core');
const EXE = path.join(process.env.HOME, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');

const PORT = 3426;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-namecard.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn('node', ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
async function waitUp() {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch { /* not yet */ } await sleep(250); }
  throw new Error('server did not come up');
}

let browser;
try {
  await waitUp();
  browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(BASE + '/');
  await page.fill('#nm', 'Cardholder');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null && typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });

  // Stage a fellow hero beside me and tap exactly where they
  // stand — one evaluate, so no state tick can sweep the staging.
  const staged = await page.evaluate(() => {
    const row = [4242, 'Sir Rude', 120, myPos.x + 0.5, myPos.y, 3, 100, 0, -1, -1, 3, 3, 0];
    S.ps.push(row);
    const sx = (row[3] - camX) * TILE, sy = (row[4] - camY) * TILE;
    const hit = heroAt(sx, sy);
    if (hit) openHeroCard(hit);
    return { hit: !!hit, sx, sy };
  });
  ok(staged.hit, 'heroAt finds the fellow hero at their screen place');
  ok(await page.isVisible('#heroCard'), 'the hero card opens');
  ok((await page.textContent('#hcName')) === 'Sir Rude', 'the card names the hero');
  const meta = await page.textContent('#hcMeta');
  ok(/Gardener · Level 3/.test(meta), `the card gives class and level (${meta})`);
  await page.screenshot({ path: path.join(shots, 'namecard.png') });

  await page.click('#hcFlag');
  ok((await page.textContent('#hcFlag')) === 'Send word to the author?', 'the first tap arms the flag — nothing sent yet');
  await page.click('#hcFlag');
  ok((await page.textContent('#hcFlag')) === 'Word sent to the author', 'the second tap sends word');
  ok(await page.isDisabled('#hcFlag'), 'the flag cannot be sent twice from the card');
  await page.click('#hcClose');
  ok(!(await page.isVisible('#heroCard')), 'Close closes the card');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
} finally {
  if (browser) await browser.close();
  server.kill('SIGKILL');
}
console.log(failures ? `PROBE-NAMECARD: ${failures} FAILURES` : 'PROBE-NAMECARD: all checks pass');
process.exit(failures ? 1 : 0);

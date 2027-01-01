// Item 33 probe (Daniel, Jan 1, 2027): a passkey ceremony in flight
// spins its button and refuses a second ceremony — a double-tap
// during a slow ceremony starts exactly ONE; a failure hands the
// button back with the error in plain words. The pulse's answer
// shows its work on the note.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');

const PORT = 18771, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-spinner.db';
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
  await page.fill('#nm', 'Spinner Hero');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(300);

  // Back to the gate, resume bridge disarmed.
  await page.evaluate(() => sessionStorage.removeItem('bfwResume'));
  await page.reload();
  await page.waitForSelector('#gate:not([hidden])', { timeout: 10000 });
  await sleep(300);

  // Stub the device: a SLOW ceremony we resolve by hand.
  await page.evaluate(() => {
    window.__getCalls = 0;
    window.__settle = null;
    const fake = () => ({
      rawId: new Uint8Array([1, 2, 3]).buffer,
      response: {
        authenticatorData: new Uint8Array(37).buffer,
        clientDataJSON: new Uint8Array([123, 125]).buffer,
        signature: new Uint8Array(64).buffer,
      },
    });
    navigator.credentials.get = () => {
      window.__getCalls++;
      return new Promise((res, rej) => { window.__settle = { res: () => res(fake()), rej }; });
    };
  });
  // Two taps in quick succession (raw clicks, as a thumb would).
  await page.evaluate(() => { document.getElementById('ent').click(); document.getElementById('ent').click(); });
  await sleep(700);
  const during = await page.evaluate(() => ({
    calls: window.__getCalls,
    disabled: document.getElementById('ent').disabled,
    spinning: document.getElementById('ent').classList.contains('spinning'),
    regDisabled: document.getElementById('reg').disabled,
  }));
  ok(during.calls === 1, 'double-tap during a slow ceremony starts exactly ONE ceremony (get calls: ' + during.calls + ')');
  ok(during.disabled && during.spinning, 'the Enter button spins and refuses clicks while the device thinks');
  await page.screenshot({ path: '/tmp/bfw-spinner.png' });

  // Fail it the way a closed prompt fails: plain words, button back.
  await page.evaluate(() => { const e = new Error('raw machinery words'); e.name = 'NotAllowedError'; window.__settle.rej(e); });
  await sleep(400);
  const after = await page.evaluate(() => ({
    disabled: document.getElementById('ent').disabled,
    spinning: document.getElementById('ent').classList.contains('spinning'),
    err: document.getElementById('err').textContent,
  }));
  ok(!after.disabled && !after.spinning, 'on failure the button comes back, spinner gone');
  ok(/passkey prompt closed/.test(after.err) && !/raw machinery/.test(after.err), 'the error speaks plainly: ' + after.err);

  // The register button guards the same way.
  await page.evaluate(() => {
    window.__createCalls = 0;
    navigator.credentials.create = () => { window.__createCalls++; return new Promise(() => {}); };
  });
  await page.fill('#nm', 'Second Hero');
  await page.evaluate(() => { document.getElementById('reg').click(); document.getElementById('reg').click(); });
  await sleep(700);
  const regState = await page.evaluate(() => ({
    calls: window.__createCalls,
    spinning: document.getElementById('reg').classList.contains('spinning'),
    entSpinning: document.getElementById('ent').classList.contains('spinning'),
  }));
  ok(regState.calls === 1 && regState.spinning, 'register: one ceremony, spinning (create calls: ' + regState.calls + ')');

  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join(' | ') : 'no page errors');
} catch (e) {
  console.log('PROBE ERROR', e.message);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

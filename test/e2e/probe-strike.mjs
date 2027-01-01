// Item 67 (Daniel, Jan 1, 2027): Strike is the most-mashed
// control and was the smallest target (64px, under Use's 74).
// This probe measures the action cluster at phone width and
// frames it — run before and after the resize (tag = argv[2]).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const tag = process.argv[2] || 'after';
const PORT = 18787, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-strike.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, label) => console.log((cond ? 'PASS' : 'FAIL') + '  ' + label);
let browser;
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Masher');
  await page.click('.clscard[data-cls="warden"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  await page.touchscreen.tap(200, 400); // a touch wakes the touch controls
  await sleep(500);
  // Show Heal in its place above Strike (its real show-condition
  // is proven by probe-heal; here it is forced visible to prove
  // the cluster's layout with all three buttons present).
  await page.evaluate(() => { const b = document.getElementById('btnHeal'); b.style.display = 'flex'; b.textContent = 'Eat Berries +4'; });
  await sleep(250);
  const m = await page.evaluate(() => {
    const r = (id) => { const e = document.getElementById(id).getBoundingClientRect(); return { w: Math.round(e.width), h: Math.round(e.height), right: Math.round(innerWidth - e.right), top: Math.round(e.top) }; };
    return { hit: r('btnHit'), act: r('btnAct'), heal: r('btnHeal'), vw: innerWidth };
  });
  console.log(`sizes [${tag}]: Strike ${m.hit.w}×${m.hit.h} · Use ${m.act.w}×${m.act.h} · Heal ${m.heal.w}×${m.heal.h} · viewport ${m.vw}`);
  ok(m.hit.right >= 8, 'the cluster keeps its right margin — nothing crowds off-screen');
  if (tag === 'after') {
    ok(m.hit.w > m.act.w && m.hit.h > m.act.h, 'Strike is now the biggest target in the cluster');
    ok(m.hit.w >= 88, `Strike is mash-sized (${m.hit.w}px)`);
    ok(m.heal.top < m.hit.top, 'Heal still rides above Strike, reachable and distinct');
  }
  await page.screenshot({ path: `test/e2e/shots/strike-${tag}-phone.png`, clip: { x: 150, y: 560, width: 240, height: 284 } });
  await page.screenshot({ path: `test/e2e/shots/strike-${tag}-full.png` });
} finally {
  if (browser) await browser.close();
  srv.kill();
}
console.log('PROBE-STRIKE DONE');

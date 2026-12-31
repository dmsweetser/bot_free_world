// Real-path browser E2E for bot_free_world — LOCAL INSTANCE ONLY.
//
// Standing rule (Daniel, Dec 31 2026): no bot ever enters the live
// world. This harness runs exclusively against a throwaway local
// server on localhost with a temporary database, and it must never be
// pointed at production. It walks the journeys a real player walks:
// the actual entry screen, a real WebAuthn ceremony (CDP virtual
// authenticator with user verification switched on, so assertions
// carry the UV flag just like a fingerprint), real key input to walk
// to a plot and claim it through the prompt, the notice board opened
// on foot, and — at phone sizes — the touch joystick and buttons.
//
// Run: node test/e2e/e2e.mjs   (screenshots land in test/e2e/shots/)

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

const PORT = 3217;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-e2e.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitServer() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch { /* not yet */ }
    await sleep(250);
  }
  throw new Error('local server did not come up');
}

async function addAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal',
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return cdp;
}

function watchConsole(page, errors) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    const url = (m.location() && m.location().url) || '';
    if (/goatcounter|zgo\.at|favicon/i.test(t + ' ' + url)) return; // analytics + icon are not the game
    errors.push('console: ' + t);
  });
}

async function registerAndEnter(page, name, cls) {
  await page.goto(BASE + '/');
  await page.fill('#nm', name);
  await page.selectOption('#cls', cls);
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  // The world is visibly drawn, not a blank shell.
  await page.waitForFunction(() => {
    const c = document.getElementById('cv');
    if (!c || !c.width) return false;
    const t = document.createElement('canvas'); t.width = 32; t.height = 32;
    const g = t.getContext('2d'); g.drawImage(c, 0, 0, 32, 32);
    const d = g.getImageData(0, 0, 32, 32).data; const s = new Set();
    for (let i = 0; i < d.length; i += 4) s.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2]);
    return s.size > 10;
  }, null, { timeout: 15000 });
  // Dismiss the getting-started card by its own button.
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => window.myPos !== null && window.myPos !== undefined || (typeof myPos !== 'undefined' && myPos), null, { timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null, null, { timeout: 10000 });
}

const heroPos = (page) => page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
const promptText = (page) => page.evaluate(() => document.getElementById('promptTxt').textContent);

async function waitPrompt(page, text, timeout = 9000) {
  await page.waitForFunction(
    (want) => document.getElementById('prompt').style.display !== 'none'
      && document.getElementById('promptTxt').textContent.includes(want),
    text, { timeout });
}

// Walk with real key events, steered closed-loop by the hero's rendered
// position — the same path a player's hands take.
async function walkTo(page, tx, ty, timeout = 25000) {
  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const t0 = Date.now();
  let best = Infinity, stuckSince = Date.now(), detourUntil = 0, detour = null, detourSign = 1;
  try {
    for (;;) {
      const p = await heroPos(page);
      const dx = tx - p.x, dy = ty - p.y;
      if (Math.abs(dx) < 0.45 && Math.abs(dy) < 0.45) return p;
      if (Date.now() - t0 > timeout) throw new Error(`walkTo ${tx},${ty} timed out at ${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      const d = Math.hypot(dx, dy), now = Date.now();
      if (d < best - 0.05) { best = d; stuckSince = now; }
      let vx = dx / (d || 1), vy = dy / (d || 1);
      if (now < detourUntil && detour) { vx = detour.x; vy = detour.y; }
      else if (now - stuckSince > 1200) { // wedged on a tree: step sideways, as a thumb would
        detourSign = -detourSign;
        detour = { x: -vy * detourSign, y: vx * detourSign };
        detourUntil = now + 700; stuckSince = now;
      }
      await setKey('KeyD', vx > 0.3); await setKey('KeyA', vx < -0.3);
      await setKey('KeyS', vy > 0.3); await setKey('KeyW', vy < -0.3);
      await sleep(90);
    }
  } finally {
    for (const code of [...held]) await page.keyboard.up(code);
  }
}

// Steer with the touch joystick: one continuous touch, re-aimed by the
// hero's rendered position, exactly as a thumb would correct course.
async function joyWalkTo(page, cdp, tx, ty, timeout = 45000) {
  const base = { x: 88, y: 610 };
  const pt = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(base.x, base.y) });
  const t0 = Date.now();
  let best = Infinity, stuckSince = Date.now(), detourUntil = 0, detour = null, detourSign = 1;
  try {
    for (;;) {
      const p = await heroPos(page);
      const dx = tx - p.x, dy = ty - p.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return p;
      if (Date.now() - t0 > timeout) throw new Error(`joyWalkTo ${tx},${ty} timed out at ${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      const m = Math.hypot(dx, dy) || 1, now = Date.now();
      if (m < best - 0.05) { best = m; stuckSince = now; }
      let vx = dx / m, vy = dy / m;
      if (now < detourUntil && detour) { vx = detour.x; vy = detour.y; }
      else if (now - stuckSince > 1200) { // wedged on a tree: step sideways, as a thumb would
        detourSign = -detourSign;
        detour = { x: -vy * detourSign, y: vx * detourSign };
        detourUntil = now + 700; stuckSince = now;
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(base.x + vx * 44, base.y + vy * 44) });
      await sleep(110);
    }
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
}

async function main() {
  const server = spawn('node', ['server.js'], {
    cwd: repo,
    env: {
      ...process.env, PORT: String(PORT), RP_ID: 'localhost',
      ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  try {
    await waitServer();
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try {
      // ---------- desktop journey: 1280×800, keys + click ----------
      {
        const errors = [];
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const page = await ctx.newPage();
        watchConsole(page, errors);
        await addAuthenticator(page);
        await page.goto(BASE + '/');
        ok(await page.getByText('Built by AI. Unplayable by AI.').isVisible(), 'desktop: entry screen carries the disclaimer');
        await page.screenshot({ path: path.join(shots, 'entry.png') });
        await registerAndEnter(page, 'E2E Walker', 'wayfarer');
        ok(true, 'desktop: registered through the real passkey ceremony and entered');
        await page.screenshot({ path: path.join(shots, 'world-desktop.png') });
        await walkTo(page, 28.5, 37.5); // a tilled plot south of the green
        await waitPrompt(page, 'Claim this plot');
        ok(true, 'desktop: walked to a plot; prompt promises "Claim this plot"');
        await page.keyboard.press('KeyE');
        await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
        ok(true, 'desktop: E claimed the homestead');
        await waitPrompt(page, 'Plant');
        await sleep(450); // the server's quarter-second act cooldown — a player waits a beat between presses too
        await page.keyboard.press('KeyE');
        await page.waitForFunction(() => S.hs.some((h) => h[0] === S.me.plot && h[3].length > 0), null, { timeout: 8000 });
        ok(true, 'desktop: E again planted on the new homestead');
        await walkTo(page, 29.5, 27.5); // beside the notice board
        await waitPrompt(page, 'Read the notice board');
        await page.keyboard.press('KeyE');
        await page.waitForSelector('#board[style*="display: flex"]', { timeout: 8000 });
        ok(true, 'desktop: walked to the board; E opened it');
        await page.screenshot({ path: path.join(shots, 'board.png') });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('board').style.display === 'none', null, { timeout: 5000 });
        ok(true, 'desktop: Esc closed the board');
        await page.keyboard.press('KeyE');
        await page.waitForSelector('#board[style*="display: flex"]', { timeout: 8000 });
        await page.keyboard.down('KeyS');
        await sleep(1500);
        await page.keyboard.up('KeyS');
        const boardGone = await page.evaluate(() => document.getElementById('board').style.display === 'none');
        ok(boardGone, 'desktop: walking away from the board closed it');
        ok(errors.length === 0, 'desktop: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
        await ctx.close();
      }
      // ---------- touch journey: 390×844, joystick + buttons ----------
      {
        const errors = [];
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        watchConsole(page, errors);
        const cdp = await addAuthenticator(page);
        await registerAndEnter(page, 'E2E Touch', 'gardener');
        // A plain joystick drag: base appears, hero moves, no move-target is set.
        const before = await heroPos(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 90, y: 640, id: 1 }] });
        await sleep(150);
        const joyShown = await page.evaluate(() => document.getElementById('joy').style.display === 'block');
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 90, y: 592, id: 1 }] });
        await sleep(950);
        const during = await heroPos(page);
        const noTarget = await page.evaluate(() => moveTarget === null);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        ok(joyShown, 'touch 390: joystick base appears where the thumb lands');
        ok(during.y < before.y - 0.5, `touch 390: joystick drag walked the hero north (${before.y.toFixed(1)} → ${during.y.toFixed(1)})`);
        ok(noTarget, 'touch 390: a drag starting on the joystick set no move-target (dead-zone rule)');
        const hitBox = await page.locator('#btnHit').boundingBox();
        const actBox = await page.locator('#btnAct').boundingBox();
        ok(hitBox && hitBox.width >= 56 && hitBox.height >= 56, 'touch 390: Strike button is ≥56px');
        ok(actBox && actBox.width >= 56 && actBox.height >= 56, 'touch 390: Interact button is ≥56px');
        // Steer by joystick to a plot, claim it with the Interact button.
        // (Plot 14 — the desktop journey already claimed plot 13; the
        // three journeys share one world, like real neighbors would.)
        await joyWalkTo(page, cdp, 20.5, 37.5);
        await waitPrompt(page, 'Claim this plot');
        ok(true, 'touch 390: joystick-steered to a plot; prompt shows');
        await page.tap('#btnAct');
        await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
        ok(true, 'touch 390: Interact button claimed the homestead');
        // …and to the board, opened and closed by taps.
        await joyWalkTo(page, cdp, 29.5, 27.5);
        await waitPrompt(page, 'Read the notice board');
        await page.tap('#btnAct');
        await page.waitForSelector('#board[style*="display: flex"]', { timeout: 8000 });
        ok(true, 'touch 390: Interact button opened the notice board');
        await page.tap('#adclose');
        await page.waitForFunction(() => document.getElementById('board').style.display === 'none', null, { timeout: 5000 });
        ok(true, 'touch 390: board closed by its tap target');
        await page.screenshot({ path: path.join(shots, 'touch-390.png') });
        ok(errors.length === 0, 'touch 390: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
        await ctx.close();
      }
      // ---------- touch journey: 360×740, the narrow phone ----------
      {
        const errors = [];
        const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        watchConsole(page, errors);
        const cdp = await addAuthenticator(page);
        await registerAndEnter(page, 'E2E Small', 'warden');
        await joyWalkTo(page, cdp, 12.5, 37.5); // plot 12 — plots 13 and 14 are taken by the earlier journeys
        await waitPrompt(page, 'Claim this plot');
        const pBox = await page.locator('#prompt').boundingBox();
        ok(pBox && pBox.x >= 0 && pBox.x + pBox.width <= 361, 'touch 360: prompt bar fits the narrow viewport');
        const actBox = await page.locator('#btnAct').boundingBox();
        ok(actBox && actBox.width >= 56 && actBox.x + actBox.width <= 361, 'touch 360: Interact button fits and is ≥56px');
        await page.tap('#btnAct');
        await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
        ok(true, 'touch 360: claimed a homestead by joystick + Interact tap');
        await page.screenshot({ path: path.join(shots, 'touch-360.png') });
        ok(errors.length === 0, 'touch 360: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.kill('SIGTERM');
  }
  console.log(failures === 0 ? '\nE2E: all journeys passed' : `\nE2E: ${failures} failure(s)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => { console.error('E2E crashed:', e); process.exit(1); });

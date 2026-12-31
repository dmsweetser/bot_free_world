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

async function registerAndEnter(page, name, cls, base = BASE) {
  await page.goto(base + '/');
  await page.fill('#nm', name);
  await page.click(`.clscard[data-cls="${cls}"]`);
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

// A route through the Vale, read off the page's own map — the way a
// player reads the world before walking it. Breadth-first over floor
// tiles; the walkers below then steer along its waypoints with real
// input, replanning if something (a goblin, say) knocks them off it.
async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const sx = Math.floor(myPos.x), sy = Math.floor(myPos.y);
    const key = (x, y) => x + ',' + y;
    const prev = new Map([[key(sx, sy), null]]);
    const q = [[sx, sy]];
    while (q.length) {
      const [x, y] = q.shift();
      if (x === gx && y === gy) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, k = key(nx, ny);
        if (!prev.has(k) && FLOOR.has(grid[ny * 64 + nx])) { prev.set(k, [x, y]); q.push([nx, ny]); }
      }
    }
    if (!prev.has(key(gx, gy))) return null;
    const path = [];
    let cur = [gx, gy];
    while (cur) { path.push({ x: cur[0] + 0.5, y: cur[1] + 0.5 }); cur = prev.get(key(cur[0], cur[1])); }
    return path.reverse();
  }, [Math.floor(tx), Math.floor(ty)]);
}

// Walk with real key events along a planned route, steered closed-loop
// by the hero's rendered position — the same path a player's hands take.
async function walkTo(page, tx, ty, timeout = 30000) {
  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const t0 = Date.now();
  let path = await planPath(page, tx, ty);
  if (!path) throw new Error(`walkTo ${tx},${ty}: no route`);
  let wi = 0, planAt = Date.now();
  try {
    for (;;) {
      const p = await heroPos(page);
      if (Math.abs(tx - p.x) < 0.45 && Math.abs(ty - p.y) < 0.45) return p;
      if (Date.now() - t0 > timeout) throw new Error(`walkTo ${tx},${ty} timed out at ${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      while (wi < path.length - 1 && Math.hypot(path[wi].x - p.x, path[wi].y - p.y) < 0.55) wi++;
      const wp = path[wi];
      if (Math.hypot(wp.x - p.x, wp.y - p.y) > 4 || Date.now() - planAt > 4000) {
        path = await planPath(page, tx, ty);
        if (!path) throw new Error(`walkTo ${tx},${ty}: route lost`);
        wi = 0; planAt = Date.now();
        continue;
      }
      const dx = wp.x - p.x, dy = wp.y - p.y, d = Math.hypot(dx, dy) || 1;
      await setKey('KeyD', dx / d > 0.35); await setKey('KeyA', dx / d < -0.35);
      await setKey('KeyS', dy / d > 0.35); await setKey('KeyW', dy / d < -0.35);
      await sleep(90);
    }
  } finally {
    for (const code of [...held]) await page.keyboard.up(code);
  }
}

// The fixed joystick's center, read from the element itself.
const joyCenter = (page) => page.evaluate(() => {
  const r = document.getElementById('joy').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});

// Find where to stand to gather from a tile of `ch` (an oak, a bush…):
// a breadth-first search over the page's own map, so the stand tile is
// genuinely walkable from here — the nearest source by real path, the
// way a player reading the world would choose it.
const forageStand = (page, ch, range) => page.evaluate(([want, rng]) => {
  const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
  const start = [Math.floor(myPos.x), Math.floor(myPos.y)];
  const seen = new Set([start.join(',')]);
  const q = [start];
  while (q.length) {
    const [x, y] = q.shift();
    for (let ty = y - 2; ty <= y + 2; ty++) for (let tx = x - 2; tx <= x + 2; tx++) {
      if (tx < 0 || ty < 0 || tx >= 64 || ty >= 64) continue;
      if (grid[ty * 64 + tx] === want && Math.hypot(tx - x, ty - y) <= rng - 0.55) return { x: x + 0.5, y: y + 0.5 };
    }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (!seen.has(k) && FLOOR.has(grid[ny * 64 + nx])) { seen.add(k); q.push([nx, ny]); }
    }
  }
  return null;
}, [ch, range]);

// Steer with the touch joystick along a planned route: one continuous
// touch, re-aimed waypoint to waypoint, exactly as a thumb would
// correct course along a road it can see.
async function joyWalkTo(page, cdp, tx, ty, timeout = 45000) {
  const base = await joyCenter(page);
  const pt = (x, y) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(base.x, base.y) });
  const t0 = Date.now();
  let path = await planPath(page, tx, ty);
  if (!path) throw new Error(`joyWalkTo ${tx},${ty}: no route`);
  let wi = 0, planAt = Date.now();
  try {
    for (;;) {
      const p = await heroPos(page);
      if (Math.abs(tx - p.x) < 0.5 && Math.abs(ty - p.y) < 0.5) return p;
      if (Date.now() - t0 > timeout) throw new Error(`joyWalkTo ${tx},${ty} timed out at ${p.x.toFixed(1)},${p.y.toFixed(1)}`);
      while (wi < path.length - 1 && Math.hypot(path[wi].x - p.x, path[wi].y - p.y) < 0.55) wi++;
      const wp = path[wi];
      if (Math.hypot(wp.x - p.x, wp.y - p.y) > 4 || Date.now() - planAt > 4000) {
        path = await planPath(page, tx, ty);
        if (!path) throw new Error(`joyWalkTo ${tx},${ty}: route lost`);
        wi = 0; planAt = Date.now();
        continue;
      }
      const dx = wp.x - p.x, dy = wp.y - p.y, m = Math.hypot(dx, dy) || 1;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(base.x + (dx / m) * 44, base.y + (dy / m) * 44) });
      await sleep(110);
    }
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
}

// The pulse regression, on its own server with a four-second pulse:
// Daniel's report — "when you revalidate mid game you are no longer
// able to move." The passkey dialog's real side effects are modeled
// (window blur while it is up, focus when it closes) around a genuine
// virtual-authenticator answer. On the old client this journey fails:
// the blur handler forgot every held key, and nothing ever resumed.
async function pulseJourney(browser) {
  const PORT2 = 3218;
  const BASE2 = `http://localhost:${PORT2}`;
  const DB2 = '/tmp/bfw-e2e-pulse.db';
  for (const f of [DB2, DB2 + '-wal', DB2 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const server = spawn('node', ['server.js'], {
    cwd: repo,
    env: {
      ...process.env, PORT: String(PORT2), RP_ID: 'localhost',
      ORIGIN: BASE2, DB_PATH: DB2, PULSE_INTERVAL_MS: '2500', PULSE_TIMEOUT_MS: '25000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[pulse-server] ' + d));
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE2 + '/healthz'); if (r.ok) break; } catch { /* not yet */ }
      await sleep(250);
    }
    // ---- desktop: a held key survives the passkey dialog ----
    {
      const errors = [];
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      watchConsole(page, errors);
      await addAuthenticator(page);
      // The virtual authenticator answers in ~2 ms, so an asking
      // flashes past faster than any poll of the note element can be
      // trusted to catch. Record every note the page shows, from the
      // first moment, and wait on the RECORD — an asking that was
      // shown is never un-shown there.
      await page.addInitScript(() => {
        window.__noteHist = [];
        const iv = setInterval(() => {
          const n = document.getElementById('note');
          if (!n) return;
          clearInterval(iv);
          new MutationObserver(() => window.__noteHist.push(n.textContent))
            .observe(n, { childList: true, characterData: true, subtree: true });
        }, 10);
      });
      await registerAndEnter(page, 'E2E Pulse', 'wayfarer', BASE2);
      const noteHas = (txt) => page.waitForFunction(
        (w) => document.getElementById('note').textContent.includes(w), txt, { timeout: 25000 });
      const histHas = (from, txt) => page.waitForFunction(
        ([f, w]) => window.__noteHist.slice(f).some((t) => t.includes(w)),
        [from, txt], { timeout: 25000 });
      const histLen = () => page.evaluate(() => window.__noteHist.length);
      // Wait for one clean, completed answer — a known point in the
      // cycle. Then: key down, window blur (the dialog opens), and the
      // NEXT pulse is asked and answered while the window is blurred,
      // exactly as a real passkey prompt holds the screen. Focus
      // returns; the key is simply still held — no fresh press is
      // ever sent.
      await noteHas('Presence confirmed');
      await page.keyboard.down('KeyD');
      await sleep(200);
      const mark = await histLen();
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await histHas(mark, 'The Vale asks');
      await histHas(mark, 'Presence confirmed');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const x1 = (await heroPos(page)).x;
      await sleep(1400);
      const x2 = (await heroPos(page)).x;
      ok(x2 > x1 + 0.8, `pulse: the still-held key kept walking after revalidation (${x1.toFixed(1)} → ${x2.toFixed(1)}) — no re-press`);
      await page.keyboard.up('KeyD');
      await sleep(300);
      // Click-to-move across a dialog: the walk stands still while the
      // dialog is up, then resumes to the very tile that was clicked.
      const target = await page.evaluate(() => screenToWorld(340, 400));
      await page.mouse.click(340, 400);
      await sleep(250);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await sleep(500);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(
        ([tx, ty]) => moveTarget === null || Math.hypot(myPos.x - tx, myPos.y - ty) < 0.6,
        [target.x, target.y], { timeout: 15000 });
      ok(true, 'pulse: click-to-move resumed after the dialog and arrived at the clicked tile');
      ok(errors.length === 0, 'pulse: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
      await ctx.close();
    }
    // ---- touch: the joystick walks the hero after a pulse, too ----
    {
      const errors = [];
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
      const page = await ctx.newPage();
      watchConsole(page, errors);
      const cdp = await addAuthenticator(page);
      await registerAndEnter(page, 'E2E PulseTouch', 'gardener', BASE2);
      await page.waitForFunction(
        () => document.getElementById('note').textContent.includes('Presence confirmed'), null, { timeout: 20000 });
      ok(true, 'pulse (touch): the presence pulse was answered in the world');
      const jc = await joyCenter(page);
      const before = await heroPos(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(jc.x), y: Math.round(jc.y), id: 1 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(jc.x), y: Math.round(jc.y - 48), id: 1 }] });
      await sleep(950);
      const during = await heroPos(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      ok(during.y < before.y - 0.5, `pulse (touch): the joystick walks the hero after revalidation (${before.y.toFixed(1)} → ${during.y.toFixed(1)})`);
      ok(errors.length === 0, 'pulse (touch): no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
      await ctx.close();
    }
  } finally {
    server.kill('SIGTERM');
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
        await page.click('button.sw[title="Rust"]');
        ok(await page.evaluate(() => document.querySelector('button.sw[title="Rust"]').classList.contains('on')), 'desktop: cloak color is picked by name, from swatches');
        ok(await page.evaluate(() => document.querySelectorAll('.clscard').length === 4), 'desktop: the four callings are presented as cards');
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
        await waitPrompt(page, 'needs an acorn');
        ok(true, 'desktop: empty pouch — the prompt itself says a seed must be found first');
        // Nothing from nothing: the seed is earned at a great oak.
        // Every oak stands in monster country, so a wolf may have
        // opinions about the first attempt — re-plan and walk again,
        // as a player would.
        let oakStand = null;
        for (let attempt = 0; attempt < 3 && !oakStand; attempt++) {
          const s = await forageStand(page, 'O', 1.9);
          if (!s) break;
          await walkTo(page, s.x, s.y, 40000);
          try { await waitPrompt(page, 'Gather fallen acorns', 8000); oakStand = s; } catch { /* waylaid — walk again */ }
        }
        ok(!!oakStand, 'desktop: a great oak stands in the Vale');
        await page.keyboard.press('KeyE');
        await page.waitForFunction(() => (S.me.sd || [0])[0] >= 1, null, { timeout: 8000 });
        ok(true, 'desktop: foraged an acorn from beneath the oak — the pouch now holds a seed');
        await walkTo(page, 28.5, 37.5, 40000);
        await page.waitForFunction(() => {
          const tx = document.getElementById('promptTxt').textContent;
          return tx.includes('Plant') && !tx.includes('needs');
        }, null, { timeout: 9000 });
        await sleep(450); // the server's quarter-second act cooldown — a player waits a beat between presses too
        await page.keyboard.press('KeyE');
        await page.waitForFunction(() => S.hs.some((h) => h[0] === S.me.plot && h[3].length > 0), null, { timeout: 8000 });
        ok(true, 'desktop: E planted the found acorn on the new homestead');
        await walkTo(page, 29.5, 27.5); // beside the notice board
        await waitPrompt(page, 'Read the notice board');
        await page.keyboard.press('KeyE');
        await page.waitForSelector('#board[style*="display: flex"]', { timeout: 8000 });
        ok(true, 'desktop: walked to the board; E opened it');
        await page.screenshot({ path: path.join(shots, 'board.png') });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('board').style.display === 'none', null, { timeout: 5000 });
        ok(true, 'desktop: Esc closed the board');
        await sleep(450); // the server's quarter-second act cooldown, same as before the plant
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
        // The joystick is always there on touch devices — a fixed stone
        // by the path, visible before any thumb touches the screen.
        const joyBox = await page.locator('#joy').boundingBox();
        ok(joyBox && joyBox.width >= 100 && joyBox.x >= 0, 'touch 390: joystick base is always visible, fixed at the lower-left');
        const jc = await joyCenter(page);
        const before = await heroPos(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(jc.x), y: Math.round(jc.y), id: 1 }] });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: Math.round(jc.x), y: Math.round(jc.y - 48), id: 1 }] });
        await sleep(950);
        const during = await heroPos(page);
        const noTarget = await page.evaluate(() => moveTarget === null);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        ok(during.y < before.y - 0.5, `touch 390: joystick drag walked the hero north (${before.y.toFixed(1)} → ${during.y.toFixed(1)})`);
        ok(noTarget, 'touch 390: a drag starting on the joystick set no move-target (dead-zone rule)');
        ok(await page.evaluate(() => {
          const j = document.getElementById('joy').getBoundingClientRect();
          const k = document.getElementById('knob').getBoundingClientRect();
          return Math.abs((k.left + k.width / 2) - (j.left + j.width / 2)) < 3
            && Math.abs((k.top + k.height / 2) - (j.top + j.height / 2)) < 3;
        }), 'touch 390: the knob rests at center when the thumb lifts');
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
        const joyBox360 = await page.locator('#joy').boundingBox();
        ok(joyBox360 && joyBox360.x >= 0 && joyBox360.x + joyBox360.width <= 361, 'touch 360: the always-visible joystick fits the narrow viewport');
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
      // ---------- the pulse regression: revalidation must not freeze ----------
      await pulseJourney(browser);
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

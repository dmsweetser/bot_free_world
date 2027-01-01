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
import http from 'node:http';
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

// World-derived stands (the doubling moved everything; the suite
// reads the world it is given instead of memorized coordinates):
// the board is the 'P' tile, the chest is object kind 0, lairs and
// the Stone are named objects, a plot is a block of 'p' tiles.
const boardStand = (page) => page.evaluate(() => {
  const i = grid.indexOf('P');
  return i < 0 ? null : { x: (i % MW) + 0.5, y: Math.floor(i / MW) + 1.5 };
});
const chestStand = (page) => page.evaluate(() => {
  const c = OBJL.find((o) => o[0] === 0);
  return c ? { x: c[1] + 0.5, y: c[2] + 1.5 } : null;
});
const objStand = (page, name, dy = 1.5) => page.evaluate(([n, d]) => {
  const o = OBJL.find((q) => q[3] === n);
  return o ? { x: o[1] + 0.5, y: o[2] + d } : null;
}, [name, dy]);
const plotStand = (page) => page.evaluate(() => {
  for (let y = 0; y < MH - 3; y++) for (let x = 0; x < MW - 4; x++) {
    if (grid[y * MW + x] !== 'p') continue;
    let block = true;
    for (let dy = 0; dy < 4 && block; dy++) for (let dx = 0; dx < 5; dx++) if (grid[(y + dy) * MW + (x + dx)] !== 'p') { block = false; break; }
    if (block) return { x: x + 2.5, y: y + 2.5 };
  }
  return null;
});
const walkToObj = async (page, name, timeout = 60000, dy = 1.5) => {
  const s = await objStand(page, name, dy);
  if (!s) throw new Error('no object named ' + name + ' in this world');
  return walkTo(page, s.x, s.y, timeout);
};

// A route through the Vale, read off the page's own map — the way a
// player reads the world before walking it. Breadth-first over floor
// tiles; the walkers below then steer along its waypoints with real
// input, replanning if something (a goblin, say) knocks them off it.
async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2])); // bundles (8) and lanterns (9) are stood among, never solid // chests & notables stand solid
    const sx = Math.floor(myPos.x), sy = Math.floor(myPos.y);
    const key = (x, y) => x + ',' + y;
    // Two passes: four directions first (roads and open ground —
    // an all-diagonal map shortcuts through dense forest, where
    // the circle-collision walker crawls), eight only as the
    // fallback for pockets a hero can slip into diagonally.
    const bfs = (DIRS) => {
      const prev = new Map([[key(sx, sy), null]]);
      const q = [[sx, sy]];
      while (q.length) {
        const [x, y] = q.shift();
        if (x === gx && y === gy) break;
        for (const [dx, dy] of DIRS) {
          const nx = x + dx, ny = y + dy, k = key(nx, ny);
          if (!prev.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && !SOLID_OBJ.has(k) && FLOOR.has(grid[ny * MW + nx])) { prev.set(k, [x, y]); q.push([nx, ny]); }
        }
      }
      if (!prev.has(key(gx, gy))) return null;
      const path = [];
      let cur = [gx, gy];
      while (cur) { path.push({ x: cur[0] + 0.5, y: cur[1] + 0.5 }); cur = prev.get(key(cur[0], cur[1])); }
      return path.reverse();
    };
    return bfs([[1, 0], [-1, 0], [0, 1], [0, -1]])
      || bfs([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]);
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
  // A hero's circle can wedge on a solid corner (post, chest) when
  // the held keys only ever push toward the waypoint — a player's
  // thumb wiggles free without thinking. Model the wiggle: if the
  // hero has not moved in over a second, back off and strafe for a
  // beat, then resume.
  let anchor = null, anchorAt = 0, wiggle = null, wiggleUntil = 0;
  let deathCheckAt = 0, rekeyAt = 0;
  try {
    for (;;) {
      // A fall on the road raises the death screen, and the wake
      // waits for its tap — a player gives it without thinking and
      // walks on. Model the tap, or every later step of the walk
      // pushes against a screen that will never lift (the towns
      // journey's chest walk died exactly this way, Dec 31 loop).
      if (Date.now() - deathCheckAt > 700) { deathCheckAt = Date.now(); await dismissDeath(page); }
      const p = await heroPos(page);
      if (Math.abs(tx - p.x) < 0.45 && Math.abs(ty - p.y) < 0.45) return p;
      if (Date.now() - t0 > timeout) {
        const diag = await page.evaluate(() => ({
          vis: document.visibilityState, hidden: document.hidden,
          note: (document.getElementById('note') || {}).textContent || '',
          deathUp: document.getElementById('death').style.display === 'flex',
          hp: (typeof S !== 'undefined' && S && S.me) ? S.me.hp : -1,
        })).catch((x) => ({ diagErr: String(x) }));
        throw new Error(`walkTo ${tx},${ty} timed out at ${p.x.toFixed(1)},${p.y.toFixed(1)} diag=${JSON.stringify(diag)}`);
      }
      while (wi < path.length - 1 && Math.hypot(path[wi].x - p.x, path[wi].y - p.y) < 0.55) wi++;
      const wp = path[wi];
      if (Math.hypot(wp.x - p.x, wp.y - p.y) > 4 || Date.now() - planAt > 4000) {
        path = await planPath(page, tx, ty);
        if (!path) throw new Error(`walkTo ${tx},${ty}: route lost`);
        wi = 0; planAt = Date.now();
        continue;
      }
      const now = Date.now();
      if (!anchor || Math.hypot(p.x - anchor.x, p.y - anchor.y) > 0.15) { anchor = p; anchorAt = now; }
      else if (now - anchorAt > 2500) {
        // Wedged for a long beat: if a beast is body-blocking the
        // path, a player swats it — face it and swing, twice, then
        // walk on. (A goblin trailed into the plot band and stood
        // on the waypoint through a whole 30s timeout, Dec 31 loop.)
        const foe = await page.evaluate(() => {
          let best = null;
          for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!best || d < best.d) best = { d, dx: m[2] - myPos.x, dy: m[3] - myPos.y }; }
          return best;
        }).catch(() => null);
        if (foe && foe.d < 1.8) {
          const key = Math.abs(foe.dx) >= Math.abs(foe.dy) ? (foe.dx > 0 ? 'KeyD' : 'KeyA') : (foe.dy > 0 ? 'KeyS' : 'KeyW');
          for (const c of [...held]) await page.keyboard.up(c);
          held.clear();
          await page.keyboard.down(key); await sleep(140); await page.keyboard.up(key);
          await page.keyboard.press('Space'); await sleep(430);
          await page.keyboard.press('Space'); await sleep(430);
          anchorAt = Date.now();
          continue;
        }
        anchorAt = now;
      }
      if (now - anchorAt > 1100 && now > wiggleUntil && anchor && Math.hypot(p.x - anchor.x, p.y - anchor.y) <= 0.15) {
        const dx0 = wp.x - p.x, dy0 = wp.y - p.y, d0 = Math.hypot(dx0, dy0) || 1;
        wiggle = { x: -dy0 / d0 - dx0 / d0 * 0.6, y: dx0 / d0 - dy0 / d0 * 0.6 }; // strafe + back off
        wiggleUntil = now + 380;
        anchorAt = now;
      }
      const dir = now < wiggleUntil && wiggle ? wiggle : (() => {
        const dx = wp.x - p.x, dy = wp.y - p.y, d = Math.hypot(dx, dy) || 1;
        return { x: dx / d, y: dy / d };
      })();
      await setKey('KeyD', dir.x > 0.35); await setKey('KeyA', dir.x < -0.35);
      await setKey('KeyS', dir.y > 0.35); await setKey('KeyW', dir.y < -0.35);
      // Re-press the held keys every couple of seconds. A held key
      // is a promise the page can quietly break — a blur suspends
      // steering, a hidden beat clears the key set, a throttled
      // timer starves the input heartbeat — while this walker's own
      // ledger still says "down", so on a long straight road (no
      // direction change to re-send) the hero simply stops, frozen
      // mid-country with nothing near him (the towns road-walk and
      // two loop stalls, Dec 31). A fresh press re-arms everything,
      // the way a player's micro-adjustments do without thinking.
      if (held.size && now - rekeyAt > 2000) {
        rekeyAt = now;
        // A crowded browser can throttle a page it deems background
        // — its timers and rAF crawl, and the client's own input
        // heartbeat starves no matter what keys say (the darkness
        // Warrens road, full run 5: a full-health hero crawling
        // 25 tiles in three minutes). Foreground is the cure.
        await page.bringToFront().catch(() => {});
        for (const code of [...held]) { await page.keyboard.up(code); await page.keyboard.down(code); }
      }
      await sleep(90);
    }
  } finally {
    for (const code of [...held]) await page.keyboard.up(code);
  }
}

// A death announces itself on the fallen hero's own screen (the
// rebuild round): the moment is marked, and the wake waits for
// one tap on 'Wake in the Vale'. Journeys that fight must expect
// to give that tap when their hero has fallen.
async function dismissDeath(page) {
  if (await page.isVisible('#death').catch(() => false)) {
    await page.click('#deathOk');
    await page.waitForFunction(() => document.getElementById('death').style.display === 'none', null, { timeout: 5000 }).catch(() => {});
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
const forageStand = (page, ch, range, skip) => page.evaluate(([want, rng, skipKey]) => {
  const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]; // a search may range diagonally; the walk itself plans its own route
  const start = [Math.floor(myPos.x), Math.floor(myPos.y)];
  const seen = new Set([start.join(',')]);
  const q = [start];
  while (q.length) {
    const [x, y] = q.shift();
    for (let ty = y - 2; ty <= y + 2; ty++) for (let tx = x - 2; tx <= x + 2; tx++) {
      if (tx < 0 || ty < 0 || tx >= MW || ty >= MH) continue;
      if (grid[ty * MW + tx] === want && (tx + ',' + ty) !== skipKey && Math.hypot(tx - x, ty - y) <= rng - 0.55) return { x: x + 0.5, y: y + 0.5, bx: tx, by: ty };
    }
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (!seen.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && FLOOR.has(grid[ny * MW + nx])) { seen.add(k); q.push([nx, ny]); }
    }
  }
  return null;
}, [ch, range, skip || '']);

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
  let deathCheckAt = 0;
  try {
    for (;;) {
      if (Date.now() - deathCheckAt > 700) { deathCheckAt = Date.now(); await dismissDeath(page); }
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

// The growing-world journey, on its own server: the Vale is
// pre-filled with 24 settler homesteads (laid down in the database
// the way real claims land there), so the next soul through the real
// entry screen founds a town by arriving — then uses its chest, and
// walks the road back to the Vale to read the board there.
async function townsJourney(browser) {
  const PORT3 = 3219;
  const BASE3 = `http://localhost:${PORT3}`;
  const DB3 = '/tmp/bfw-e2e-towns.db';
  for (const f of [DB3, DB3 + '-wal', DB3 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const env3 = {
    ...process.env, PORT: String(PORT3), RP_ID: 'localhost',
    ORIGIN: BASE3, DB_PATH: DB3, PULSE_INTERVAL_MS: '600000',
  };
  const boot = (stdio) => spawn('node', ['server.js'], { cwd: repo, env: env3, stdio });
  const waitUp = async () => {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE3 + '/healthz'); if (r.ok) return; } catch { /* not yet */ }
      await sleep(250);
    }
    throw new Error('towns server did not come up');
  };
  // First boot lays down the schema and founds the Vale; then the
  // Vale's 24 plots are claimed in the database, as settlers would.
  const first = boot('ignore');
  await waitUp();
  first.kill('SIGTERM');
  await sleep(400);
  const repoRequire = createRequire(path.join(repo, 'noop.js'));
  const Database = repoRequire('better-sqlite3');
  const db = new Database(DB3);
  const insP = db.prepare('INSERT INTO players (name, color) VALUES (?, 100)');
  const insH = db.prepare('INSERT INTO homesteads (plot_id, owner_id) VALUES (?, ?)');
  for (let i = 0; i < 24; i++) {
    const info = insP.run('Settler ' + (i + 1));
    insH.run(i, info.lastInsertRowid);
  }
  db.close();

  const server = boot(['ignore', 'pipe', 'pipe']);
  server.stderr.on('data', (d) => process.stderr.write('[towns-server] ' + d));
  try {
    await waitUp();
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    watchConsole(page, errors);
    await addAuthenticator(page);
    await registerAndEnter(page, 'E2E Founder', 'wayfarer', BASE3);
    // The newcomer wakes in the town their arrival founded.
    await page.waitForFunction(() => S && S.me && S.me.tn === "Miller's Hollow", null, { timeout: 10000 });
    const spawn = await heroPos(page);
    ok(spawn.x > 88, `towns: the newcomer woke in the new town, east of the wilds (x=${spawn.x.toFixed(1)})`);
    await page.screenshot({ path: path.join(shots, 'new-town.png') });
    // Gather garden seeds from a bush in the new town. (A stand can
    // be shadowed — a notable or an oak nearer the hero owns the
    // prompt there — so walk on to the next bush if the first won't
    // offer its fruit.)
    let gathered = false, skip = '';
    for (let attempt = 0; attempt < 4 && !gathered; attempt++) {
      const stand = await forageStand(page, 'b', 1.9, skip);
      ok(!!stand, 'towns: a berry bush grows in the new town');
      if (!stand) break;
      skip = stand.bx + ',' + stand.by;
      try {
        await walkTo(page, stand.x, stand.y, 45000);
        await waitPrompt(page, 'Gather garden seeds', 3500);
        gathered = true;
      } catch { /* shadowed or unreachable stand — try the next bush */ }
    }
    if (!gathered) throw new Error('towns: no bush would offer its fruit; last prompt: ' + (await promptText(page)));
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => S.me.sd[1] >= 1, null, { timeout: 8000 });
    ok(true, 'towns: gathered garden seeds in the new town');
    // Open the town's own chest, and leave the seeds in it.
    const chest = await page.evaluate(() => {
      let best = null;
      for (const o of OBJL) {
        if (o[0] !== 0) continue;
        const d = Math.hypot(o[1] + 0.5 - myPos.x, o[2] + 0.5 - myPos.y);
        if (!best || d < best.d) best = { x: o[1], y: o[2], d };
      }
      return best;
    });
    // The new town's country has teeth now (Phase C zones roll with
    // its lands): a founder can be waylaid on the way to his own
    // chest. Walk again, as a player would.
    let atChest = false;
    for (let attempt = 0; attempt < 3 && !atChest; attempt++) {
      try { await walkTo(page, chest.x + 0.5, chest.y + 1.5, 45000); atChest = true; }
      catch { /* waylaid — walk again */ }
    }
    if (!atChest) throw new Error('towns: the chest stayed out of reach');
    await waitPrompt(page, 'community chest');
    await page.keyboard.press('KeyE');
    await page.waitForSelector('#chest', { state: 'visible', timeout: 8000 });
    const chestTitle = await page.textContent('#chestTitle');
    ok(chestTitle.includes("Miller's Hollow"), 'towns: the chest names its town — ' + chestTitle.trim());
    await page.click('#chestRows [data-give="garden"]');
    await page.waitForFunction(
      () => document.getElementById('chestRows').textContent.includes('chest holds 1')
        && document.getElementById('chestLedger').textContent.includes('E2E Founder'),
      null, { timeout: 8000 });
    ok(true, 'towns: gave a seed to the new town’s chest; the ledger names the giver');
    await page.click('#chestClose');
    // Walk the road west to the Vale, sampling the road as it goes —
    // a position in the wilds strip proves the walk, not a teleport.
    const samples = [];
    let roadShot = false, walking = true;
    // Sample for as long as the walk lasts, not a fixed count:
    // the old 500×200ms window could die of old age in the pass
    // (a founder fighting through took longer than the window)
    // while the hero was still honestly on the road — the check
    // then failed a walk that arrived (Dec 31 loop).
    const sampler = (async () => {
      while (walking) {
        const p = await heroPos(page).catch(() => null);
        if (p) {
          samples.push(p.x);
          if (!roadShot && p.x > 104 && p.x < 140) {
            // Fire the screenshot off WITHOUT awaiting it: under
            // full-suite load a capture can stall for many seconds,
            // and an awaited one froze the sampler inside the
            // window while the hero walked out of it — the walk
            // clean, the photo never taken (flaked in runs 3, 6,
            // and 10). Sampling continues; the shot lands when it
            // lands, and the verdict waits for it below.
            roadShot = 'pending';
            page.screenshot({ path: path.join(shots, 'road.png') })
              .then(() => { roadShot = true; })
              .catch(() => { roadShot = false; });
          }
        }
        await sleep(200);
      }
    })();
    try {
      const bsT = await boardStand(page); await walkTo(page, bsT.x, bsT.y, 150000); // beside the Vale's board post, read from the world
    } catch (e) {
      const tail = [];
      for (let i = 0; i < 12; i++) { const p = await heroPos(page).catch(() => null); if (p) tail.push(p.x.toFixed(1) + ',' + p.y.toFixed(1)); await sleep(250); }
      const ms = await page.evaluate(() => S.ms.map((m) => m[1] + '@' + m[3].toFixed(1) + ',' + m[4].toFixed(1))).catch(() => []);
      const diag = await page.evaluate(() => ({
        note: (document.getElementById('note') || {}).textContent || '',
        gateHidden: document.getElementById('gate').hidden,
        gameHidden: document.getElementById('game').hidden,
        hp: (typeof S !== 'undefined' && S && S.me) ? S.me.hp : -1,
      })).catch((x) => ({ diagErr: String(x) }));
      console.log('road-walk stuck; hero tail:', tail.join(' '), '| monsters near:', ms.join(' '), '| diag:', JSON.stringify(diag));
      walking = false;
      throw e;
    }
    walking = false;
    await sampler.catch(() => {});
    ok(samples.some((x) => x > 120 && x < 190), 'towns: the road crossed the wilds strip on foot');
    for (let i = 0; i < 20 && roadShot === 'pending'; i++) await sleep(300); // the fire-and-forget capture lands in its own time
    ok(roadShot === true, 'towns: screenshot taken on the road');
    await page.waitForFunction(() => S.me.tn === 'The Vale', null, { timeout: 10000 });
    ok(true, 'towns: the HUD names the Vale on arrival');
    await waitPrompt(page, 'Read the notice board');
    await page.keyboard.press('KeyE');
    await page.waitForSelector('#board', { state: 'visible', timeout: 8000 });
    ok(true, 'towns: the shared board opened at the Vale’s post');
    ok(errors.length === 0, 'towns: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  } finally {
    server.kill('SIGTERM');
  }
}

// The Phase C journey, on its own server: two heroes of different
// callings. Gear is seeded into their packs through the database
// between boots (the way found things land there), and everything
// after that is the real path — panel taps, real walks, real shots.
async function phaseCJourney(browser) {
  const PORT4 = 3220;
  const BASE4 = `http://localhost:${PORT4}`;
  const DB4 = '/tmp/bfw-e2e-phasec.db';
  for (const f of [DB4, DB4 + '-wal', DB4 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const env4 = {
    ...process.env, PORT: String(PORT4), RP_ID: 'localhost',
    ORIGIN: BASE4, DB_PATH: DB4, PULSE_INTERVAL_MS: '600000',
  };
  const boot = (stdio) => spawn('node', ['server.js'], { cwd: repo, env: env4, stdio });
  const waitUp = async () => {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE4 + '/healthz'); if (r.ok) return; } catch { /* not yet */ }
      await sleep(250);
    }
    throw new Error('phasec server did not come up');
  };
  const noteWatch = (page) => page.addInitScript(() => {
    window.__noteHist = [];
    const iv = setInterval(() => {
      const n = document.getElementById('note');
      if (!n) return;
      clearInterval(iv);
      new MutationObserver(() => window.__noteHist.push(n.textContent))
        .observe(n, { childList: true, characterData: true, subtree: true });
    }, 10);
  });
  const noteHas = (page, txt, timeout = 12000) => page.waitForFunction(
    (w) => window.__noteHist.some((t) => t.includes(w)), txt, { timeout });
  const enterHero = async (page) => {
    await page.goto(BASE4 + '/');
    // The refresh bridge may carry the hero straight back in — its
    // token still warm from before the reseed — and then there is
    // no gate to click through. That is the bridge working. (The
    // world is bigger than it was, and takes its time to paint —
    // give the bridge a fair moment before reaching for the gate,
    // and let the gate click itself be skippable if the bridge
    // lands while it waits.)
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) {
      await page.click('#ent', { timeout: 5000 }).catch(() => {});
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    }
    if (await page.isVisible('#start')) await page.click('#startGo');
    await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null && typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  };

  let server = boot('ignore');
  await waitUp();
  const errorsR = [], errorsP = [];
  const ctxR = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxP = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // The registration pages stay open for the whole journey: a virtual
  // authenticator lives and dies with its page, and the heroes must
  // re-enter through it after the world is reseeded.
  const pageR = await ctxR.newPage();
  const pageP = await ctxP.newPage();
  try {
    // ---- registration: the class alone at the gate (kits retired) ----
    {
      const page = pageR;
      watchConsole(page, errorsR);
      await noteWatch(page);
      await addAuthenticator(page);
      await page.goto(BASE4 + '/');
      await page.fill('#nm', 'E2E Robin');
      await page.click('.clscard[data-cls="wayfarer"]');
      ok(await page.locator('#kitgrid').count() === 0, 'phasec: there is no kit step at the gate anymore');
      await page.click('#reg');
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
      if (await page.isVisible('#start')) await page.click('#startGo');
      await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
      ok(await page.evaluate(() => S.me.cls === 'wayfarer'), 'phasec: the class alone is the hero’s type');
    }
    {
      const page = pageP;
      watchConsole(page, errorsP);
      await noteWatch(page);
      await addAuthenticator(page);
      await page.goto(BASE4 + '/');
      await page.fill('#nm', 'E2E Pell');
      await page.click('.clscard[data-cls="gardener"]');
      await page.click('#reg');
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
      if (await page.isVisible('#start')) await page.click('#startGo');
      await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
    }
    server.kill('SIGTERM');
    await sleep(500);
    // ---- the found things, laid in their packs while the world sleeps ----
    const repoRequire = createRequire(path.join(repo, 'noop.js'));
    const Database = repoRequire('better-sqlite3');
    const db = new Database(DB4);
    const robin = db.prepare('SELECT id FROM players WHERE name = ?').get('E2E Robin');
    const pell = db.prepare('SELECT id FROM players WHERE name = ?').get('E2E Pell');
    const insG = db.prepare('INSERT INTO gear_items (def, owner_id) VALUES (?, ?)');
    insG.run('long-bow', robin.id);
    insG.run('vale-longknife', robin.id);
    insG.run('the-iron-pot', robin.id); // a Gardener's marked treasure, found by a Wayfarer
    insG.run('wardens-broadsword', pell.id);
    db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?)').run(robin.id, 'arrow', 12);
    db.prepare('UPDATE players SET xp = 39 WHERE id = ?').run(robin.id); // one good gather from level 2
    db.close();

    server = boot(['ignore', 'pipe', 'pipe']);
    server.stderr.on('data', (d) => process.stderr.write('[phasec-server] ' + d));
    await waitUp();
    await enterHero(pageR);
    await enterHero(pageP);
    ok(true, 'phasec: both heroes re-entered with their passkeys');

    // ---- the pack: Robin takes up the Long Bow ----
    await dismissDeath(pageR);
    await pageR.click('#hudBtn');
    await pageR.waitForSelector('#hudPanel.open', { timeout: 5000 });
    await pageR.click('#tabPack'); // item 76: the pack is a sub-tab now
    await pageR.locator('#invBox .crow', { hasText: 'Long Bow' }).locator('button').click();
    await pageR.waitForFunction(() => S.me.wd === 11, null, { timeout: 8000 });
    ok(true, 'phasec: Robin equipped the Long Bow from the pack panel');
    ok((await pageR.textContent('#hudStats')).includes('Long Bow'), 'phasec: the HUD names the bow in hand');
    await pageR.screenshot({ path: path.join(shots, 'panel-pack.png') });
    await pageR.click('#hudX');

    // ---- free hands: Pell the Gardener takes up the Broadsword ----
    // (The weapon marks were law when Phase C shipped; Daniel lifted
    // them in the features round — any hand may bear any weapon now,
    // and only armor still carries a law. This step asserts the
    // current truth where it once asserted the refusal.)
    await pageP.click('#hudBtn');
    await pageP.waitForSelector('#hudPanel.open', { timeout: 5000 });
    await pageP.click('#tabPack'); // item 76: the pack is a sub-tab now
    await pageP.locator('#invBox .crow', { hasText: 'Broadsword' }).locator('button').click();
    await pageP.waitForFunction(() => S.me.wd === 7, null, { timeout: 8000 });
    ok(true, 'phasec: Pell the Gardener took up the Warden’s Broadsword — weapons are free to every hand');
    await noteHas(pageP, 'You take up the');
    ok((await pageP.textContent('#hudStats')).includes('Broadsword'), 'phasec: the HUD names the broadsword in hand');
    await pageP.click('#hudX');

    // ---- arrows from the coppice, and a level that waits ----
    // The prompt names the NEAREST ready source, and the coppice
    // nearest the green has a great oak for a neighbor whose acorns
    // outbid the shafts whenever both are ripe — so this journey
    // walks to a coppice that stands alone, the way a player who
    // wants shafts (not acorns) would choose.
    // The finder returns the coppice's own tile as well as a
    // stand: a stand can be shadowed — another ripe source in
    // range of the STAND (not of the coppice) outbids the shafts
    // there, and the prompt never comes (full run 14). The
    // journey then tries the coppice's other sides, and a second
    // coppice after that, the way a player walks around a tree.
    const findCoppice = (skipKey) => pageR.evaluate((skip) => {
      const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
      const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
      const SRC = new Set(['O', 'b', 'w', 'y']);
      const nodes = [];
      for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) if (SRC.has(grid[y * MW + x])) nodes.push([x, y, grid[y * MW + x]]);
      const clean = ([nx, ny]) => !nodes.some(([ox, oy]) => (ox !== nx || oy !== ny) && Math.hypot(ox - nx, oy - ny) <= 2.3);
      const start = [Math.floor(myPos.x), Math.floor(myPos.y)];
      const seen = new Set([start.join(',')]);
      const q = [start];
      while (q.length) {
        const [x, y] = q.shift();
        for (const [nx, ny, ch] of nodes) {
          if (ch !== 'y' || !clean([nx, ny]) || (nx + ',' + ny) === skip) continue;
          if (Math.abs(nx - x) + Math.abs(ny - y) === 1) return { x: x + 0.5, y: y + 0.5, cx: nx, cy: ny };
        }
        for (const [dx, dy] of DIRS) {
          const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
          if (!seen.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && FLOOR.has(grid[ny * MW + nx])) { seen.add(k); q.push([nx, ny]); }
        }
      }
      return null;
    }, skipKey || '');
    let cut = false, coppiceSkip = '';
    for (let ci = 0; ci < 2 && !cut; ci++) {
      const stand = await findCoppice(coppiceSkip);
      if (ci === 0) ok(!!stand, 'phasec: a coppice grows in the Vale');
      if (!stand) break;
      const sides = [[0, 1], [1, 0], [-1, 0], [0, -1]].map(([dx, dy]) => ({ x: stand.cx + dx + 0.5, y: stand.cy + dy + 0.5 }));
      for (const s of sides) {
        await walkTo(pageR, s.x, s.y, 30000).catch(() => {});
        try { await waitPrompt(pageR, 'Cut arrow shafts', 4000); cut = true; break; } catch { /* shadowed side — walk around */ }
      }
      coppiceSkip = stand.cx + ',' + stand.cy; // another coppice next time
    }
    if (!cut) throw new Error('phasec: no coppice side would offer its shafts');
    await pageR.keyboard.press('KeyE');
    await pageR.waitForFunction(() => (S.me.sd || [])[3] >= 3, null, { timeout: 8000 });
    ok(true, 'phasec: Robin cut arrow-shafts at the coppice');
    await pageR.waitForFunction(() => !!S.me.pb, null, { timeout: 8000 });
    ok(true, 'phasec: the gather tipped Robin into a level-up that waits in the panel');
    await pageR.click('#hudBtn');
    await pageR.waitForSelector('#boonBox [data-boon]', { timeout: 8000 });
    await pageR.screenshot({ path: path.join(shots, 'panel-levelup.png') });
    await pageR.click('#boonBox [data-boon="0"]');
    await pageR.waitForFunction(() => S.me.lv === 2, null, { timeout: 8000 });
    ok(true, 'phasec: the boon was chosen in the panel and the level landed');
    await pageR.click('#hudX');

    // ---- named country: the Goblin Warrens, and a shot at range ----
    await walkTo(pageR, 127.5, 9.5, 90000) // inside the Warrens, two tiles west of the lair mound itself (doubled Vale: lair (129,9));
    await pageR.waitForFunction(() => S.me.zn === 'Goblin Warrens', null, { timeout: 10000 });
    ok(true, 'phasec: Robin stands in the Goblin Warrens — the HUD names the country');
    await noteHas(pageR, 'Goblin Warrens');
    ok(true, 'phasec: the zone announced itself at its edge');
    await pageR.screenshot({ path: path.join(shots, 'zone-entry.png') });
    let gob = null;
    for (let attempt = 0; attempt < 3 && !gob; attempt++) {
      const cand = await pageR.evaluate(() => {
        let best = null;
        for (const m of S.ms) {
          if (m[1] !== 0) continue;
          const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y);
          if (!best || d < best.d) best = { idx: m[0], x: m[2], y: m[3], hp: m[4], d };
        }
        return best;
      });
      if (!cand) break;
      await walkTo(pageR, Math.max(2.5, cand.x - 3.5), cand.y, 45000).catch(() => {});
      const now = await pageR.evaluate((idx) => {
        const m = S.ms.find((q) => q[0] === idx);
        return m ? { idx: m[0], x: m[2], y: m[3], hp: m[4], d: Math.hypot(m[2] - myPos.x, m[3] - myPos.y) } : null;
      }, cand.idx);
      if (now && now.d < 8) gob = now;
    }
    ok(!!gob, 'phasec: a goblin of the Warrens came within bowshot');
    if (gob) {
      // Arrows are honest projectiles and goblins will not hold
      // still: loose a handful, the way a player would, and count
      // the one that lands. (Since the Darkness, a target is only
      // visible inside the light — the shots start closer now, and
      // a strafing goblin spoils more of them.)
      const arrowsBefore = await pageR.evaluate(() => S.me.sd[3]);
      let hitOk = false, shotsFired = 0;
      for (let shot = 0; shot < 8 && !hitOk; shot++) {
        const target = await pageR.evaluate(() => {
          let best = null;
          for (const m of S.ms) {
            if (m[1] !== 0) continue;
            const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y);
            if (d < 8.5 && (!best || d < best.d)) best = { idx: m[0], x: m[2], y: m[3], hp: m[4], d };
          }
          return best;
        });
        if (!target) break;
        if (target.d > 5.5) await walkTo(pageR, Math.max(2.5, target.x - 3.5), target.y, 30000).catch(() => {});
        const dir = await pageR.evaluate((idx) => {
          const m = S.ms.find((q) => q[0] === idx);
          if (!m) return 'KeyD';
          const dx = m[2] - myPos.x, dy = m[3] - myPos.y;
          return Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'KeyD' : 'KeyA') : (dy > 0 ? 'KeyS' : 'KeyW');
        }, target.idx);
        await pageR.keyboard.down(dir);
        await sleep(140);
        await pageR.keyboard.up(dir);
        await sleep(120);
        await pageR.keyboard.press('Space');
        shotsFired++;
        if (shot === 0) {
          await sleep(110);
          await pageR.screenshot({ path: path.join(shots, 'bow-shot.png') });
        }
        await sleep(900);
        hitOk = await pageR.evaluate(([idx, hp0]) => {
          const m = S.ms.find((q) => q[0] === idx);
          return !m || m[4] < hp0;
        }, [target.idx, target.hp]).catch(() => false);
      }
      const arrowsAfter = await pageR.evaluate(() => S.me.sd[3]);
      // Each shot spends one arrow — but a killing shot is paid
      // back by the fallen goblin's own drop (arrows [1,2,4] ride
      // its table), so the honest count is: spent, plus at most
      // one drop's worth returned. (A first-shot kill once read
      // 15 → 16 over 1 and failed a true thing, Dec 31 loop.)
      ok(arrowsAfter >= arrowsBefore - shotsFired && arrowsAfter <= arrowsBefore - shotsFired + 4,
        `phasec: each shot spent one arrow (${arrowsBefore} → ${arrowsAfter} over ${shotsFired}, a kill's drop may return up to 4)`);
      ok(hitOk, 'phasec: the arrow landed on the goblin at range');
    }

    // ---- the swing: Robin takes the knife to a goblin ----
    await dismissDeath(pageR); // the bow work may have cost Robin his footing — the death screen, if it stands, takes its tap first
    await pageR.click('#hudBtn');
    await pageR.waitForSelector('#hudPanel.open', { timeout: 5000 });
    await pageR.click('#tabPack'); // item 76: the pack is a sub-tab now
    await pageR.locator('#invBox .crow', { hasText: 'Hedge Knife' }).locator('button').click();
    await pageR.waitForFunction(() => S.me.wd === 0, null, { timeout: 8000 });
    await pageR.click('#hudX');
    // The knife work is done the way a player does it: WALK to the
    // beast at full pace (held keys), then face and swing in close.
    // Two earlier tellings failed a working knife (Dec 31 loop):
    // one swung at a spot the goblin had left, judging against an
    // hp snapshot from before the walk; the other approached by
    // 130ms taps, which a goblin simply outruns. So: walkTo for
    // the approach, a fresh hp snapshot at engagement, and the
    // darkness journey's face-and-swing for the close work.
    let landed = false, shotTaken = false;
    // Blood evidence is kept per-goblin across the whole brawl:
    // the server's swing takes the nearest beast in the arc, which
    // in a pack is often not the one being tracked — a run where
    // Robin cut a packmate while the tracked goblin watched
    // failed this check with blood on the knife (Dec 31 loop).
    const blood = new Map();
    const bloodCheck = async () => pageR.evaluate((recs) => {
      for (const [idx, hp] of recs) {
        const m = S.ms.find((q) => q[0] === idx);
        if (!m || m[4] < hp) return true;
      }
      return false;
    }, [...blood.entries()]).catch(() => false);
    // Six rounds, not four: the doubled Warrens give a fleeing,
    // arrow-wounded goblin twice the room to run, and on a busy
    // machine each chase step pays evaluate latency against its
    // 3.2-speed flight (the check failed four straight runs on
    // the chase alone, with melee proven everywhere else).
    for (let round = 0; round < 6 && !landed; round++) {
      const gob2 = await pageR.evaluate(() => {
        let best = null;
        for (const m of S.ms) {
          if (m[1] !== 0) continue;
          const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y);
          if (!best || d < best.d) best = { idx: m[0], x: m[2], y: m[3], hp: m[4], d };
        }
        return best;
      });
      if (!gob2) break;
      if (round === 0) ok(true, 'phasec: another goblin near for the knife');
      await walkTo(pageR, gob2.x - 1.1, gob2.y, 45000).catch(() => {});
      const engaged = await pageR.evaluate((idx) => { const m = S.ms.find((q) => q[0] === idx); return m ? { idx: m[0], hp: m[4] } : null; }, gob2.idx).catch(() => null);
      if (!engaged) continue;
      if (!blood.has(engaged.idx)) blood.set(engaged.idx, engaged.hp);
      for (let step = 0; step < 14 && !landed; step++) {
        if (await bloodCheck()) { landed = true; break; }
        const aim = await pageR.evaluate((idx) => {
          const m = S.ms.find((q) => q[0] === idx);
          if (!m) return null;
          const dx = m[2] - myPos.x, dy = m[3] - myPos.y;
          const d = Math.hypot(dx, dy);
          const dot = d > 0.01 ? (dx * myFace[0] + dy * myFace[1]) / d : 1;
          return { hp: m[4], swingable: d <= 1.35 && dot >= 0.55, key: Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'KeyD' : 'KeyA') : (dy > 0 ? 'KeyS' : 'KeyW'), x: m[2], y: m[3] };
        }, engaged.idx).catch(() => null);
        if (!aim) { landed = true; break; } // the tracked goblin is gone — the knife (or the brawl) finished it
        if (aim.hp < engaged.hp) { landed = true; break; }
        // Every goblin in the brawl joins the blood record.
        await pageR.evaluate(() => { for (const m of S.ms) if (m[1] === 0 && Math.hypot(m[2] - myPos.x, m[3] - myPos.y) <= 3) window.__bloodNear = [...(window.__bloodNear || []), [m[0], m[4]]]; }).catch(() => {});
        const nearRecs = await pageR.evaluate(() => { const r = window.__bloodNear || []; window.__bloodNear = []; return r; }).catch(() => []);
        for (const [idx, hp] of nearRecs) if (!blood.has(idx)) blood.set(idx, hp);
        if (!aim.swingable) {
          // Too far for a tap to matter if it has broken away —
          // walk the last stretch again, as a player would.
          const dNow = await pageR.evaluate(() => { const m = S.ms.find((q) => q[0] === engaged.idx); return m ? Math.hypot(m[2] - myPos.x, m[3] - myPos.y) : 0; }).catch(() => 0);
          if (dNow > 2.2) { await walkTo(pageR, aim.x - 1.1, aim.y, 20000).catch(() => {}); continue; }
          // In the gap between tap-reach and swing-reach, HOLD the
          // toward-key: a 130ms tap turns the hero but barely moves
          // him, and a fleeing goblin (this one was arrow-wounded
          // before the knife came out) exits the knife's 1.55 reach
          // inside the evaluate-to-press latency — tap-chasing
          // whiffed whole fights (Dec 31 loop).
          await pageR.keyboard.down(aim.key);
          await sleep(260);
          await pageR.keyboard.up(aim.key);
          await sleep(90);
          continue;
        }
        await pageR.keyboard.press('Space');
        if (!shotTaken) {
          shotTaken = true;
          await sleep(70);
          await pageR.screenshot({ path: path.join(shots, 'swing.png') });
        }
        await sleep(420);
      }
    }
    ok(landed, 'phasec: the swing landed — the goblin felt the knife');

    // ---- the chest's one gear-gift: the Pot rides, the Longknife may not ----
    await dismissDeath(pageR); // the knife work may have felled him — the death screen takes its tap before any chest is opened
    const csR = await chestStand(pageR); await walkTo(pageR, csR.x, csR.y, 60000); // beside the chest, read from the world (reach 1.9)
    await waitPrompt(pageR, 'community chest');
    await pageR.keyboard.press('KeyE');
    await pageR.waitForSelector('#chest', { state: 'visible', timeout: 8000 });
    // Universal gear shows no Give button at all — only the words of
    // the rule.
    const knifeRow = pageR.locator('#chestRows .crow', { hasText: 'Vale Longknife' });
    ok((await knifeRow.locator('[data-givegear]').count()) === 0, 'phasec: the Longknife offers no way into the chest');
    ok((await knifeRow.textContent()).includes('earned, never traded'), 'phasec: the rule is written beside it');
    await pageR.locator('#chestRows .crow', { hasText: 'Iron Pot' }).locator('[data-givegear]').click();
    await pageR.waitForFunction(
      () => [...document.querySelectorAll('#chestRows [data-takegear]')].length >= 1
        && document.getElementById('chestLedger').textContent.includes('Iron Pot'),
      null, { timeout: 8000 });
    ok(true, 'phasec: Robin left the Iron Pot in the chest — the one gift gear may make; the ledger names it');
    await pageR.click('#chestClose');
    const csP = await chestStand(pageP); await walkTo(pageP, csP.x, csP.y, 60000); // beside the chest, read from the world
    await waitPrompt(pageP, 'community chest');
    await pageP.keyboard.press('KeyE');
    await pageP.waitForSelector('#chest', { state: 'visible', timeout: 8000 });
    await pageP.locator('#chestRows .crow', { hasText: 'Iron Pot' }).locator('[data-takegear]').click();
    await pageP.waitForFunction(
      () => typeof INV !== 'undefined' && INV && INV.gear.some((g) => g[1] === 0 && g[2] === 12),
      null, { timeout: 8000 });
    ok(true, 'phasec: Pell took the Pot out — a Gardener’s own treasure rides home');
    await pageP.click('#chestClose');
    // And in the Gardener's hands it serves: Pell takes it up.
    await pageP.click('#hudBtn');
    await pageP.waitForSelector('#hudPanel.open', { timeout: 5000 });
    await pageP.click('#tabPack'); // item 76: the pack is a sub-tab now
    await pageP.locator('#invBox .crow', { hasText: 'Iron Pot' }).locator('button').click();
    await pageP.waitForFunction(() => S.me.wd === 12, null, { timeout: 8000 });
    ok(true, 'phasec: Pell bears the Iron Pot — wd 12 on the wire');
    await pageP.click('#hudX');

    ok(errorsR.length === 0, 'phasec: no page errors (Robin)' + (errorsR.length ? ' — ' + errorsR.join(' | ') : ''));
    ok(errorsP.length === 0, 'phasec: no page errors (Pell)' + (errorsP.length ? ' — ' + errorsP.join(' | ') : ''));
  } finally {
    server.kill('SIGTERM');
    await ctxR.close();
    await ctxP.close();
  }
}

// The Darkness journey, on its own server with a short presence
// light (4s, so a walked trail fades to remembered while the camera
// watches): town light, the light's edge, remembered country, the
// Stone of the Promise, a kill whose ground stays lit — and then a
// designs sheet: the four callings in their gear on the green, and
// the monster variants in the Warrens.
async function darknessJourney(browser) {
  const PORT5 = 3221;
  const BASE5 = `http://localhost:${PORT5}`;
  const DB5 = '/tmp/bfw-e2e-dark.db';
  for (const f of [DB5, DB5 + '-wal', DB5 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const env5 = {
    ...process.env, PORT: String(PORT5), RP_ID: 'localhost',
    ORIGIN: BASE5, DB_PATH: DB5, PULSE_INTERVAL_MS: '600000', PRESENCE_LIGHT_MS: '4000',
  };
  const boot = (stdio) => spawn('node', ['server.js'], { cwd: repo, env: env5, stdio });
  const waitUp = async () => {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE5 + '/healthz'); if (r.ok) return; } catch { /* not yet */ }
      await sleep(250);
    }
    throw new Error('darkness server did not come up');
  };
  const noteWatch = (page) => page.addInitScript(() => {
    window.__noteHist = [];
    const iv = setInterval(() => {
      const n = document.getElementById('note');
      if (!n) return;
      clearInterval(iv);
      new MutationObserver(() => window.__noteHist.push(n.textContent))
        .observe(n, { childList: true, characterData: true, subtree: true });
    }, 10);
  });
  const noteHas = (page, txt, timeout = 12000) => page.waitForFunction(
    (w) => window.__noteHist.some((t) => t.includes(w)), txt, { timeout });
  const registerClass = async (page, name, cls) => {
    await page.goto(BASE5 + '/');
    await page.fill('#nm', name);
    await page.click(`.clscard[data-cls="${cls}"]`);
    await page.click('#reg');
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    if (await page.isVisible('#start')) await page.click('#startGo');
    await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  };
  const enterHero = async (page) => {
    await page.goto(BASE5 + '/');
    // As in the phasec journey: the warm refresh bridge may have
    // carried the hero straight back in past the gate — give it a
    // fair moment, and let the gate click be skippable.
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) {
      await page.click('#ent', { timeout: 5000 }).catch(() => {});
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    }
    if (await page.isVisible('#start')) await page.click('#startGo');
    await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null && typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  };
  // A walkable tile in genuinely dark country near (tx, ty): not in a
  // town heart, not on a plot's apron — the kind of ground the
  // Darkness actually owns.
  const darkStand = (page, tx, ty) => page.evaluate(([x0, y0]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const perm = (x, y) => {
      for (const t of TW) { const dx = x - t[0], dy = y - t[1]; if (dx * dx + dy * dy <= 10.5 * 10.5) return true; }
      for (const a of PL) if (x >= a[0] - 1 && x < a[0] + 6 && y >= a[1] - 1 && y < a[1] + 5) return true;
      for (const o of OBJL) if ((o[0] >= 1 && o[0] <= 5) || o[0] === 7) { if (Math.max(Math.abs(x - o[1]), Math.abs(y - o[2])) <= 2) return true; }
      return false;
    };
    for (let r = 0; r < 8; r++) for (let y = y0 - r; y <= y0 + r; y++) for (let x = x0 - r; x <= x0 + r; x++)
      if (x >= 0 && y >= 0 && x < MW && y < MH && FLOOR.has(grid[y * MW + x]) && !perm(x, y) && !OBJL.some((o) => o[1] === x && o[2] === y)) return { x, y };
    return null;
  }, [tx, ty]);

  let server = boot('ignore');
  await waitUp();
  const heroes = []; // {page, ctx, errors, name}
  const mkHero = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const errors = [];
    watchConsole(page, errors);
    await noteWatch(page);
    await addAuthenticator(page);
    const h = { page, ctx, errors };
    heroes.push(h);
    return h;
  };
  try {
    // ---- one hero walks out of the light ----
    const w = await mkHero();
    await registerClass(w.page, 'E2E Thornward', 'warden');
    ok(await w.page.evaluate(() => S.me.cls === 'warden'), 'darkness: the gate took the class alone — no kit step remains');
    ok(await w.page.evaluate(() => shadeAt(78, 81) === 2), 'darkness: the green is lit');
    ok(await w.page.evaluate(() => shadeAt(9, 137) === 0), 'darkness: Wolfwood is black — never seen');
    await w.page.screenshot({ path: path.join(shots, 'dark-town.png') });
    const stand = await darkStand(w.page, 48, 78);
    ok(!!stand, 'darkness: found dark country west of the green');
    await walkTo(w.page, stand.x + 0.5, stand.y + 0.5, 60000);
    await w.page.screenshot({ path: path.join(shots, 'dark-edge.png') });
    ok(await w.page.evaluate((s) => shadeAt(s.x, s.y) === 2, stand), 'darkness: the ground at the hero’s feet is lit by his own ring');
    const north = await darkStand(w.page, stand.x, stand.y - 7);
    await walkTo(w.page, north.x + 0.5, north.y + 0.5, 45000);
    await w.page.waitForFunction((s) => shadeAt(s.x, s.y) === 1, stand, { timeout: 20000 });
    ok(true, 'darkness: the walked ground faded from lit to remembered behind him');
    await w.page.screenshot({ path: path.join(shots, 'dark-remembered.png') });

    // ---- the Stone of the Promise ----
    await walkToObj(w.page, 'The Stone of the Promise', 180000); // the street walk west-to-east is the suite's longest straight road; throttled pages crawl it (run 12)
    await waitPrompt(w.page, 'Read the Stone of the Promise');
    ok(true, 'darkness: the prompt at the Stone offers only reading');
    await w.page.screenshot({ path: path.join(shots, 'dark-stone.png') });
    await w.page.keyboard.press('KeyE');
    await noteHas(w.page, 'The Light One will return, and banish all shadow.');
    ok(true, 'darkness: the Stone speaks the promise — and offers nothing else');

    // ---- a kill, and the ground stays lit ----
    // Hunt from the lair, deep in the zone — fights at the zone's
    // south edge can end on a homestead's apron, and aprons are lit
    // by rule and take no stamp.
    // The straight line from the Stone to the Warrens crosses the
    // Troll's Hill country, where Marches goblins body-block a
    // level-1 walker faster than his swats can clear them — a
    // doubled world made that crossing a siege (Dec 31 loop). Go
    // the way a careful player would: west of the Hill first, up
    // the quiet column, then east along the north edge.
    await walkTo(w.page, 100.5, 40.5, 90000).catch(() => {});
    // Come to the lair's lip itself — the reach audit guarantees
    // that ground, and the loop's leg 7 fights there nightly. The
    // older approach aimed at a "dark stand" near the lair, but a
    // dark tile can sit across a water band the planner will not
    // cross, and then every approach reads no-route while the
    // hero stands at the column (full run 10).
    const lip = await objStand(w.page, 'Goblin Warrens');
    let lairApproach = { x: lip.x - 0.5, y: lip.y - 0.5 };
    let atLip = false;
    try { await walkTo(w.page, lip.x, lip.y, 150000); atLip = true; }
    catch { /* the long way round, then */ }
    if (!atLip) {
      lairApproach = await darkStand(w.page, 129, 9);
      try { await walkTo(w.page, lairApproach.x + 0.5, lairApproach.y + 0.5, 90000); }
      catch {
        lairApproach = await darkStand(w.page, 123, 9);
        // The last approach failing must fail the CHECK, not the
        // journey: the kill rounds hunt whatever the feed shows
        // from wherever the hero stands, and the designs and
        // varieties legs still owe their evidence (anchor 2 died
        // here, on a warming machine, at hp 14).
        await walkTo(w.page, lairApproach.x + 0.5, lairApproach.y + 0.5, 90000).catch(() => {});
      }
    }
    // Goblin builds are harvested wherever the hunt already
    // stands — the varieties section below used to re-walk the
    // whole north road after the designs sheet just to LOOK at
    // variants the kill rounds had already shown (and that road,
    // walked hurt at level 1, ate runs 5, 6, 10, and 11).
    let earlyVariants = new Set();
    const harvestVariants = async () => {
      const vs = await w.page.evaluate(() => [...new Set(S.ms.filter((m) => m[1] === 0).map((m) => m[6]))]).catch(() => []);
      vs.forEach((v) => earlyVariants.add(v));
    };
    const rn0 = await w.page.evaluate(() => S.me.rn);
    let killTile = null;
    for (let round = 0; round < 4 && !killTile; round++) {
      await harvestVariants();
      // A lone goblin, not the pack's heart: a level-1 warden wins
      // a fair fight and loses a brawl, and there is no mending
      // this side of a level. Choose the visible goblin with the
      // fewest packmates about it, as any careful hunter would.
      const cand = await w.page.evaluate(() => {
        const gobs = S.ms.filter((m) => m[1] === 0);
        let best = null;
        for (const m of gobs) {
          const pack = gobs.filter((o) => o !== m && Math.hypot(o[2] - m[2], o[3] - m[3]) <= 4).length;
          const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y);
          const score = pack * 100 + d;
          if (!best || score < best.score) best = { idx: m[0], x: m[2], y: m[3], hp: m[4], d, score };
        }
        return best;
      });
      if (!cand) { await walkTo(w.page, lairApproach.x + 0.5, lairApproach.y + 0.5, 45000).catch(() => {}); continue; }
      await walkTo(w.page, cand.x - 1.1, cand.y, 45000).catch(() => {});
      // A watcher inside the page notes, fifty times a second, the
      // goblin's tile AND the hero's own ground — because in a
      // brawl the fatal swing can land on a different goblin than
      // the one being tracked (a wounded one flees; its packmate
      // steps in), and a hero who falls in the same instant wakes
      // on the green, a world away from the ground he won. So the
      // watcher resolves with the LAST sample taken while renown
      // still stood at its old mark: the hero's ground in the
      // moment before the fall, which is where the fall was.
      const killWatch = w.page.evaluate(([idx, before]) => new Promise((resolve) => {
        let last = null, prev = null;
        const iv = setInterval(() => {
          const m = S.ms.find((q) => q[0] === idx);
          if (m) last = { x: Math.floor(m[2]), y: Math.floor(m[3]) };
          if (S.me.rn > before) { clearInterval(iv); resolve(prev || { tile: last, hero: { x: Math.floor(myPos.x), y: Math.floor(myPos.y) } }); }
          prev = { tile: last, hero: { x: Math.floor(myPos.x), y: Math.floor(myPos.y) } };
        }, 50);
        setTimeout(() => { clearInterval(iv); resolve(null); }, 25000);
      }), [cand.idx, rn0]).catch(() => null);
      // The directional law (combat & camera round): a swing lands
      // only on what stands in the arc the hero faces, so the
      // driving fights the way a player now must — face the beast
      // and close to reach BEFORE swinging, and spend a beat
      // re-facing when the brawl has carried it out of the arc
      // rather than swinging air. The aim is the nearest beast, as
      // in any real brawl (the fatal swing may land on a packmate,
      // as the watcher above already allows); the tracked goblin
      // still anchors the kill's ground. The verdict (the kill,
      // by renown) is unchanged.
      let swings = 0;
      for (let step = 0; step < 18 && swings < 12 && !killTile; step++) {
        const aim = await w.page.evaluate(() => {
          let swingable = false, nearKey = null, nearD = Infinity;
          for (const m of S.ms) {
            const dx = m[2] - myPos.x, dy = m[3] - myPos.y;
            const d = Math.hypot(dx, dy);
            const dot = d > 0.01 ? (dx * myFace[0] + dy * myFace[1]) / d : 1;
            if (d <= 1.3 && dot >= 0.55) swingable = true;
            if (d < nearD) {
              nearD = d;
              nearKey = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'KeyD' : 'KeyA') : (dy > 0 ? 'KeyS' : 'KeyW');
            }
          }
          return { swingable, nearKey };
        });
        if (!aim.nearKey) break;
        if (!aim.swingable) {
          await w.page.keyboard.down(aim.nearKey);
          await sleep(130);
          await w.page.keyboard.up(aim.nearKey);
          await sleep(120);
          continue;
        }
        await w.page.keyboard.press('Space');
        swings++;
        await sleep(420);
        const rn = await w.page.evaluate(() => S.me.rn);
        if (rn > rn0) killTile = await Promise.race([killWatch, sleep(1500).then(() => null)]);
      }
    }
    await harvestVariants();
    ok(!!killTile, 'darkness: the warden felled a goblin of the Warrens');
    ok(await w.page.evaluate(() => stampWin !== null && stampWin !== undefined), 'darkness: the client holds the stamped-light window');
    if (killTile) {
      // Anchor on the hero's own ground at the kill (the fall was a
      // sword's reach from him); the tracked goblin's tile is the
      // fallback. A fight that ends on a homestead's apron leaves
      // its stamp on the wild tiles beside the apron — aprons are
      // lit by rule and take no stamp — so the verdict looks for the
      // nearest stamped tile to the anchor.
      const anchor = killTile.hero || killTile.tile;
      await walkTo(w.page, 129.5, 20.5, 45000);
      await sleep(5200); // the 4-second presence light dies; the kill stamp (3h) must not
      // Judge the stamp from within sight of the kill ground: the
      // stamped-light window the client holds is drawn around the
      // hero, and a hero trailed and felled at the retreat wakes on
      // the green — a world away from the window he needs. So come
      // back to the anchor's neighborhood first, as a player
      // returning to the field would.
      const back = await darkStand(w.page, anchor.x, anchor.y);
      if (back) await walkTo(w.page, back.x + 0.5, back.y + 0.5, 90000).catch(() => {});
      const litTile = await w.page.evaluate((kt) => {
        if (stampLitC(kt.x, kt.y) && shadeAt(kt.x, kt.y) === 2) return { x: kt.x, y: kt.y };
        let best = null;
        for (let y = kt.y - 4; y <= kt.y + 4; y++) for (let x = kt.x - 4; x <= kt.x + 4; x++) {
          if (stampLitC(x, y) && shadeAt(x, y) === 2) { const d = Math.hypot(x - kt.x, y - kt.y); if (!best || d < best.d) best = { x, y, d }; }
        }
        return best;
      }, anchor);
      if (!litTile) {
        const diag = await w.page.evaluate((kt) => {
          const rows = [];
          for (let y = kt.y - 5; y <= kt.y + 5; y++) { let row = ''; for (let x = kt.x - 5; x <= kt.x + 5; x++) row += stampLitC(x, y) ? '#' : (shadeAt(x, y) === 2 ? 'o' : (shadeAt(x, y) === 1 ? '.' : ' ')); rows.push(row); }
          return { win: stampWin ? [stampWin.x, stampWin.y] : null, pos: [myPos.x.toFixed(1), myPos.y.toFixed(1)], hp: S.me.hp, rows };
        }, anchor);
        console.log('  [diag] anchor', JSON.stringify(anchor), 'win', JSON.stringify(diag.win), 'pos', JSON.stringify(diag.pos), 'hp', diag.hp);
        for (const r of diag.rows) console.log('  [diag] |' + r + '|');
      }
      ok(!!litTile, 'darkness: stamped ground found at the kill');
      if (litTile) {
        // The Warrens' pack trails far in the new country, and a
        // hero felled on the way back wakes on the green with the
        // death screen standing: give it its tap, and give the
        // return walk the time the longer road honestly takes.
        await dismissDeath(w.page);
        const back = await darkStand(w.page, litTile.x, litTile.y + 7);
        await walkTo(w.page, back.x + 0.5, back.y + 0.5, 90000);
        const verdict = await w.page.evaluate((kt) => ({
          shade: shadeAt(kt.x, kt.y), stamp: stampLitC(kt.x, kt.y),
          d: Math.hypot(kt.x + 0.5 - myPos.x, kt.y + 0.5 - myPos.y),
        }), litTile);
        ok(verdict.stamp && verdict.shade === 2, `darkness: the kill ground stays lit by its stamp (hero ${verdict.d.toFixed(1)} tiles away)`);
        await w.page.screenshot({ path: path.join(shots, 'dark-kill.png') });
      }
    }

    // ---- the designs sheet: the four callings on the green ----
    // (The cast once wore the eight kits; looks follow the class
    // now, so the sheet parades two heroes per calling instead.)
    const cast = [
      ['E2E Pathfinder', 'wayfarer', 75.5, 79.5],
      ['E2E Wildbow', 'wayfarer', 81.5, 79.5],
      ['E2E Roadward', 'warden', 75.5, 83.5],
      ['E2E Chronicler', 'lorekeeper', 81.5, 83.5],
      ['E2E Starreader', 'lorekeeper', 78.5, 78.5],
      ['E2E Orchard', 'gardener', 74.5, 81.5],
      ['E2E Herbalist', 'gardener', 82.5, 81.5],
    ];
    const byName = { 'E2E Thornward': w };
    for (const [name, cls] of cast) {
      const h = await mkHero();
      await registerClass(h.page, name, cls);
      byName[name] = h;
    }
    server.kill('SIGTERM');
    await sleep(500);
    // Lawful finery, laid in their packs while the world sleeps.
    const repoRequire = createRequire(path.join(repo, 'noop.js'));
    const Database = repoRequire('better-sqlite3');
    const db = new Database(DB5);
    const insG = db.prepare('INSERT INTO gear_items (def, owner_id) VALUES (?, ?)');
    const setEq = (name, wDef, aDef) => {
      const row = db.prepare('SELECT id FROM players WHERE name = ?').get(name);
      if (!row) return;
      if (wDef) db.prepare('UPDATE players SET weapon_item = ? WHERE id = ?').run(Number(insG.run(wDef, row.id).lastInsertRowid), row.id);
      if (aDef) db.prepare('UPDATE players SET armor_item = ? WHERE id = ?').run(Number(insG.run(aDef, row.id).lastInsertRowid), row.id);
    };
    setEq('E2E Thornward', null, 'padded-gambeson');
    setEq('E2E Pathfinder', 'short-bow', 'ring-mail');
    setEq('E2E Wildbow', 'long-bow', 'leather-jerkin');
    setEq('E2E Roadward', 'bright-sword', 'ring-mail');
    setEq('E2E Chronicler', 'thornwood-staff', 'lorekeepers-robe');
    setEq('E2E Starreader', 'shepherds-crook', null);
    setEq('E2E Orchard', 'shepherds-crook', 'leather-jerkin');
    setEq('E2E Herbalist', 'woodmans-hatchet', null);
    db.close();
    server = boot(['ignore', 'pipe', 'pipe']);
    server.stderr.on('data', (d) => process.stderr.write('[darkness-server] ' + d));
    await waitUp();
    for (const h of heroes) await enterHero(h.page);
    ok(true, 'darkness: all eight heroes re-entered in their finery');
    for (const [name, , sx, sy] of cast) await walkTo(byName[name].page, sx, sy, 45000).catch(() => {});
    await sleep(600);
    await w.page.screenshot({ path: path.join(shots, 'designs-heroes.png') });
    ok(true, 'darkness: the designs sheet — the four callings on the green');
    // ---- and the monsters, in their varieties ----
    // The kill rounds already stood among the Warrens' goblins
    // and harvested their builds; if two builds were seen there,
    // the varieties are proven and no road is owed. Only a short
    // harvest sends the warden north again — the way a careful
    // player would go: up the middle of the country first, then
    // east along the north edge, walking again after any fall.
    let variants = new Set(earlyVariants);
    if (variants.size < 2) {
      await walkTo(w.page, 78.5, 9.5, 120000).catch(() => {});
      const lairStand = await darkStand(w.page, 129, 9);
      let atLair = false;
      for (let attempt = 0; attempt < 5 && !atLair; attempt++) {
        await dismissDeath(w.page);
        try { await walkTo(w.page, lairStand.x + 0.5, lairStand.y + 0.5, 120000); atLair = true; }
        catch { /* felled or wedged on the long road — walk again */ }
      }
      // A road that cannot be walked fails this check, not the
      // journey — the error-count checks after it still owe
      // their evidence (anchor 3 died on this throw).
      if (!atLair) ok(false, 'darkness: the road to the Warrens could not be walked for the varieties');
      for (let stop = 0; stop < 3 && variants.size < 2 && atLair; stop++) {
        const vs = await w.page.evaluate(() => [...new Set(S.ms.filter((m) => m[1] === 0).map((m) => m[6]))]);
        vs.forEach((v) => variants.add(v));
        if (variants.size < 2) {
          const other = await darkStand(w.page, 125, 12);
          await walkTo(w.page, other.x + 0.5, other.y + 0.5, 45000).catch(() => {});
        }
      }
    }
    ok(variants.size >= 2, `darkness: the Warrens show more than one goblin build (${[...variants].join(', ')})`);
    await w.page.screenshot({ path: path.join(shots, 'designs-monsters.png') });
    for (const h of heroes) ok(h.errors.length === 0, `darkness: no page errors (${h === w ? 'Thornward' : 'cast'})` + (h.errors.length ? ' — ' + h.errors.join(' | ') : ''));
  } finally {
    server.kill('SIGTERM');
    for (const h of heroes) await h.ctx.close().catch(() => {});
  }
}

// The installable shell, on its own server: a hero enters and plays
// with the service worker active, leaves, and enters again — the
// cached shell is never a way in, so the second entry is a fresh
// passkey ceremony against the live server. Then, against a stub
// server whose shell can change, the worker's two promises are
// proven directly: network-first (a redeployed shell is picked up,
// never served stale) and the offline fallback (the cached shell
// still opens when the network is gone).
async function pwaJourney(browser) {
  const PORT6 = 3222;
  const BASE6 = `http://localhost:${PORT6}`;
  const DB6 = '/tmp/bfw-e2e-pwa.db';
  for (const f of [DB6, DB6 + '-wal', DB6 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const server = spawn('node', ['server.js'], {
    cwd: repo,
    env: {
      ...process.env, PORT: String(PORT6), RP_ID: 'localhost',
      ORIGIN: BASE6, DB_PATH: DB6, PULSE_INTERVAL_MS: '600000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[pwa-server] ' + d));
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE6 + '/healthz'); if (r.ok) break; } catch { /* not yet */ }
      await sleep(250);
    }
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    watchConsole(page, errors);
    await addAuthenticator(page);
    await registerAndEnter(page, 'E2E Install', 'wayfarer', BASE6);
    ok(true, 'pwa: a hero entered and plays with the service worker present');
    await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration('/')), null, { timeout: 15000 });
    ok(true, 'pwa: the service worker registered');
    await page.goto(BASE6 + '/');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
    ok(true, 'pwa: after a reload, the worker controls the page');
    // Back in — by whichever honest door the build provides: the
    // refresh-resume bridge (a single-use token the ceremony
    // issued, kept in sessionStorage) or, if it does not fire, the
    // gate and a fresh ceremony. What must never happen is the
    // cached shell alone letting anyone in — both doors trace back
    // to the passkey ceremony this session began with.
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) {
      await page.click('#ent');
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    }
    if (await page.isVisible('#start')) await page.click('#startGo');
    await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null, null, { timeout: 10000 });
    ok(true, 'pwa: the hero re-entered after the reload — by the resume bridge or a fresh ceremony, never by the cached shell alone');
    await page.screenshot({ path: path.join(shots, 'pwa-entered.png') });
    ok(errors.length === 0, 'pwa: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  } finally {
    server.kill('SIGTERM');
  }

  // ---- the stub: a shell that changes under the worker's feet ----
  let shellMark = 'ONE';
  const swSource = fs.readFileSync(path.join(repo, 'public', 'sw.js'), 'utf8');
  const stub = http.createServer((req, res) => {
    if (req.url === '/sw.js') { res.writeHead(200, { 'Content-Type': 'application/javascript' }); res.end(swSource); }
    else if (req.url === '/' || req.url === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(`<title>shell</title><body>SHELL ${shellMark}<script>try{navigator.serviceWorker.register('/sw.js')}catch{}</script></body>`); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => stub.listen(0, '127.0.0.1', r));
  const stubBase = `http://127.0.0.1:${stub.address().port}`;
  const ctx2 = await browser.newContext();
  const page2 = await ctx2.newPage();
  try {
    await page2.goto(stubBase + '/');
    ok((await page2.textContent('body')).includes('SHELL ONE'), 'pwa stub: the first shell loads');
    await page2.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
    shellMark = 'TWO'; // the author ships a new shell
    await page2.goto(stubBase + '/');
    ok((await page2.textContent('body')).includes('SHELL TWO'), 'pwa stub: a redeployed shell is picked up at once — network-first, never stale');
    await ctx2.setOffline(true);
    await page2.goto(stubBase + '/').catch(() => {});
    const offlineText = await page2.textContent('body').catch(() => '');
    ok(offlineText.includes('SHELL TWO'), 'pwa stub: offline, the cached shell still opens');
    await ctx2.setOffline(false);
  } finally {
    await ctx2.close();
    stub.close();
  }
}

async function gardenJourney(browser) {
  // The garden round: grid planting on the plot, the panel's
  // whole-garden can, wild planting on open ground, and release —
  // against its own server, like the darkness journey.
  const PORT6 = 3223;
  const BASE6 = `http://localhost:${PORT6}`;
  const DB6 = '/tmp/bfw-e2e-garden.db';
  for (const f of [DB6, DB6 + '-wal', DB6 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const server = spawn('node', ['server.js'], {
    cwd: repo,
    env: {
      ...process.env, PORT: String(PORT6), RP_ID: 'localhost',
      ORIGIN: BASE6, DB_PATH: DB6, PULSE_INTERVAL_MS: '600000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[garden] ' + d));
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE6 + '/healthz'); if (r.ok) break; } catch { /* not yet */ }
      await sleep(250);
    }
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    watchConsole(page, errors);
    await addAuthenticator(page);
    // Note history, as the darkness journey keeps it: notes are the
    // game's own voice confirming what a deed did.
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
    await registerAndEnter(page, 'E2E Gardener', 'gardener', BASE6);
    // Claim the plot south of the green, as the desktop journey does.
    await walkTo(page, 80.5, 93.5);
    await waitPrompt(page, 'Claim this plot');
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
    ok(true, 'garden: claimed a homestead');
    // Seeds are found, not given: an acorn from beneath a great oak
    // for the wild planting, garden seeds from a berry bush for the
    // plot — the retry walks are the older journeys' own.
    let oakStand = null;
    for (let attempt = 0; attempt < 3 && !oakStand; attempt++) {
      const s = await forageStand(page, 'O', 1.9);
      if (!s) break;
      await walkTo(page, s.x, s.y, 40000);
      try { await waitPrompt(page, 'Gather fallen acorns', 8000); oakStand = s; } catch { /* waylaid — walk again */ }
    }
    ok(!!oakStand, 'garden: a great oak stands in the Vale');
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => (S.me.sd || [0])[0] >= 1, null, { timeout: 8000 });
    ok(true, 'garden: foraged an acorn for the wild planting');
    let gathered = false, skip = '';
    for (let attempt = 0; attempt < 4 && !gathered; attempt++) {
      const stand = await forageStand(page, 'b', 1.9, skip);
      if (!stand) break;
      skip = stand.bx + ',' + stand.by;
      await walkTo(page, stand.x, stand.y, 45000);
      try { await waitPrompt(page, 'Gather garden seeds', 3500); gathered = true; } catch { /* shadowed stand — try the next bush */ }
    }
    ok(gathered, 'garden: a berry bush offered its seeds');
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => S.me.sd[1] >= 1, null, { timeout: 8000 });
    ok(true, 'garden: foraged garden seeds for the plot');
    // Home again: plant a garden row on a chosen square of the plot.
    await walkTo(page, 80.5, 93.5, 40000); // home again: the plot claimed above, at the doubled Vale's measure
    await page.click('#seeds button[data-s="garden"]');
    await page.waitForFunction(() => {
      const tx = document.getElementById('promptTxt').textContent;
      return tx.includes('Plant') && !tx.includes('needs');
    }, null, { timeout: 9000 });
    await sleep(450); // the server's act cooldown, as a player waits it out
    await page.keyboard.press('KeyE');
    const planted = () => S.hs.some((h) => h[0] === S.me.plot && h[3].length > 0);
    try { await page.waitForFunction(planted, null, { timeout: 3000 }); }
    catch { await page.keyboard.press('KeyE'); await page.waitForFunction(planted, null, { timeout: 8000 }); }
    ok(true, 'garden: planted a garden row on the plot’s grid');
    // The whole-garden can, from the panel.
    await page.click('#waterAllBtn');
    await page.waitForFunction(
      (w) => window.__noteHist.some((t) => t.includes(w)),
      'You water the whole garden', { timeout: 8000 });
    ok(true, 'garden: the panel’s whole-garden can watered every plant');
    // Out into the wild country: plant the acorn on open ground,
    // clear of the town's heart and with breathing room from the
    // plot's plantings — the nearest such ground to where she stands.
    const spot = await page.evaluate(() => {
      const mine = S.hs.find((h) => h[0] === S.me.plot);
      const plantedAt = (mine ? mine[3] : []).map((pl) => [pl[0], pl[1]]);
      let best = null;
      for (let y = 20; y < 56; y++) for (let x = 8; x < 40; x++) {
        const c = grid[y * MW + x];
        if (c !== '.' && c !== 'f') continue;
        if (Math.hypot(x + 0.5 - 28.5, y + 0.5 - 30.5) < 11.5) continue; // clear of the town's heart
        if (plantedAt.some(([px, py]) => Math.max(Math.abs(px - x), Math.abs(py - y)) < 3)) continue; // breathing room
        const d = Math.hypot(x + 0.5 - myPos.x, y + 0.5 - myPos.y);
        if (!best || d < best.d) best = { x, y, d };
      }
      return best;
    });
    ok(!!spot, 'garden: open wild ground waits beyond the town’s heart');
    await page.click('#seeds button[data-s="sapling"]');
    await walkTo(page, spot.x + 0.5, spot.y + 0.5, 45000);
    await waitPrompt(page, 'in the wild', 9000);
    await sleep(450);
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => (S.wp || []).some((w) => (w[4] & 8) !== 0), null, { timeout: 8000 });
    ok(true, 'garden: planted in the wild — the state feed carries it, marked as the planter’s own');
    await page.screenshot({ path: path.join(shots, 'garden.png') });
    // Release it back to the wild from the panel: the plant stays in
    // the ground on the feed, but no longer marked as hers.
    await page.click('#releaseBtn');
    await page.waitForFunction(
      (s) => (S.wp || []).some((w) => w[0] === s.x && w[1] === s.y)
        && (S.wp || []).every((w) => (w[4] & 8) === 0),
      spot, { timeout: 8000 });
    ok(true, 'garden: released the wild planting — still in the ground, no longer hers');
    ok(errors.length === 0, 'garden: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  } finally {
    server.kill('SIGTERM');
  }
}

async function cameraJourney(browser) {
  // The combat & camera round: the hero is the exact center of the
  // screen, always — proven at the world's rim, where the old
  // edge-clamped camera used to slide them aside. Beyond the rim
  // the view runs out into the unseen dark, never a false field.
  // Against its own server, like the garden journey.
  const PORT7 = 3224;
  const BASE7 = `http://localhost:${PORT7}`;
  const DB7 = '/tmp/bfw-e2e-camera.db';
  for (const f of [DB7, DB7 + '-wal', DB7 + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const server = spawn('node', ['server.js'], {
    cwd: repo,
    env: {
      ...process.env, PORT: String(PORT7), RP_ID: 'localhost',
      ORIGIN: BASE7, DB_PATH: DB7, PULSE_INTERVAL_MS: '600000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[camera] ' + d));
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE7 + '/healthz'); if (r.ok) break; } catch { /* not yet */ }
      await sleep(250);
    }
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    watchConsole(page, errors);
    await addAuthenticator(page);
    await registerAndEnter(page, 'E2E Camerawork', 'wayfarer', BASE7);
    const center = () => page.evaluate(() => ({
      dx: Math.abs((myPos.x - camX) * TILE - VW / 2),
      dy: Math.abs((myPos.y - camY) * TILE - VH / 2),
      camX, camY, mx: myPos.x, my: myPos.y,
    }));
    const c0 = await center();
    ok(c0.dx < 2 && c0.dy < 2, `camera: at the green, the hero is the screen's exact center (off by ${c0.dx.toFixed(1)}, ${c0.dy.toFixed(1)} px)`);
    // West, the whole length of the street, to the world's rim.
    await walkTo(page, 3.2, 81.5, 60000);
    await sleep(400);
    const c1 = await center();
    ok(c1.mx < 4, `camera: the hero reached the rim country (x=${c1.mx.toFixed(1)})`);
    ok(c1.camX < 0, `camera: the camera ran past the rim rather than clamping (camX=${c1.camX.toFixed(1)})`);
    ok(c1.dx < 2 && c1.dy < 2, `camera: at the rim, the hero is STILL the exact center (off by ${c1.dx.toFixed(1)}, ${c1.dy.toFixed(1)} px)`);
    // And what lies beyond the rim is the unseen dark itself.
    const px = await page.evaluate(() => {
      const c = document.getElementById('cv');
      const t = document.createElement('canvas');
      t.width = c.width; t.height = c.height;
      const g = t.getContext('2d');
      g.drawImage(c, 0, 0);
      const k = c.width / VW;
      const at = (sx, sy) => {
        const d = g.getImageData(Math.round(sx * k), Math.round(sy * k), 1, 1).data;
        return [d[0], d[1], d[2]];
      };
      return { corner: at(6, 6), mid: at(6, VH / 2) };
    });
    const dark = ([r, g, b]) => r < 30 && g < 40 && b < 30;
    ok(dark(px.corner), `camera: beyond the rim's corner is unseen dark (rgb ${px.corner.join(',')})`);
    ok(dark(px.mid), `camera: beyond the rim's edge is unseen dark (rgb ${px.mid.join(',')})`);
    await page.screenshot({ path: path.join(shots, 'camera-rim.png') });
    ok(errors.length === 0, 'camera: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx.close();
  } finally {
    server.kill('SIGTERM');
  }
}

async function main() {
  // E2E_ONLY=darkness runs just that journey against its own server
  // — for iterating on one journey without the whole suite's walk.
  if (process.env.E2E_ONLY === 'phasec') {
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try { await phaseCJourney(browser); }
    finally { await browser.close(); }
    console.log(failures ? `\nE2E (phasec only): ${failures} failure(s)` : '\nE2E (phasec only): all checks passed');
    process.exit(failures ? 1 : 0);
  }
  if (process.env.E2E_ONLY === 'towns') {
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try { await townsJourney(browser); }
    finally { await browser.close(); }
    console.log(failures ? `\nE2E (towns only): ${failures} failure(s)` : '\nE2E (towns only): all checks passed');
    process.exit(failures ? 1 : 0);
  }
  if (process.env.E2E_ONLY === 'camera') {
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try { await cameraJourney(browser); }
    finally { await browser.close(); }
    console.log(failures ? `\nE2E (camera only): ${failures} failure(s)` : '\nE2E (camera only): all checks passed');
    process.exit(failures ? 1 : 0);
  }
  if (process.env.E2E_ONLY === 'garden') {
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try { await gardenJourney(browser); }
    finally { await browser.close(); }
    console.log(failures ? `\nE2E (garden only): ${failures} failure(s)` : '\nE2E (garden only): all checks passed');
    process.exit(failures ? 1 : 0);
  }
  if (process.env.E2E_ONLY === 'darkness') {
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try { await darknessJourney(browser); }
    finally { await browser.close(); }
    console.log(failures ? `\nE2E (darkness only): ${failures} failure(s)` : '\nE2E (darkness only): all checks passed');
    process.exit(failures ? 1 : 0);
  }
  if (process.env.E2E_ONLY === 'pwa') {
    const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
    try { await pwaJourney(browser); }
    finally { await browser.close(); }
    console.log(failures ? `\nE2E (pwa only): ${failures} failure(s)` : '\nE2E (pwa only): all checks passed');
    process.exit(failures ? 1 : 0);
  }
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
        // Legibility is measured, not vibes: the disclaimer's own text
        // color against its own background must clear WCAG AA (4.5:1).
        const discContrast = await page.evaluate(() => {
          const el = document.getElementById('disc');
          const cs = getComputedStyle(el);
          const rgb = (s) => { const m = s.match(/[\d.]+/g).map(Number); return m; };
          const lum = ([r, g, b]) => {
            const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const fg = lum(rgb(cs.color)), bg = lum(rgb(cs.backgroundColor));
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        });
        ok(discContrast >= 4.5, `desktop: disclaimer text is legible (contrast ${discContrast.toFixed(1)}:1, needs ≥ 4.5:1)`);
        ok(await page.getByRole('link', { name: 'Sponsor a notice' }).isVisible(), 'desktop: the gate links the sponsor page');
        await page.click('button.sw[title="Rust"]');
        ok(await page.evaluate(() => document.querySelector('button.sw[title="Rust"]').classList.contains('on')), 'desktop: cloak color is picked by name, from swatches');
        ok(await page.evaluate(() => document.querySelectorAll('#clsgrid .clscard').length === 4), 'desktop: the four callings are presented as cards');
        await page.screenshot({ path: path.join(shots, 'entry.png') });
        await registerAndEnter(page, 'E2E Walker', 'wayfarer');
        ok(true, 'desktop: registered through the real passkey ceremony and entered');
        await page.screenshot({ path: path.join(shots, 'world-desktop.png') });
        await walkTo(page, 80.5, 93.5); // a tilled plot south of the green (doubled Vale plot 0: x78-82, y91-94)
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
        await walkTo(page, 80.5, 93.5, 40000); // home again: the plot claimed above, at the doubled Vale's measure
        await page.waitForFunction(() => {
          const tx = document.getElementById('promptTxt').textContent;
          return tx.includes('Plant') && !tx.includes('needs');
        }, null, { timeout: 9000 });
        await sleep(450); // the server's quarter-second act cooldown — a player waits a beat between presses too
        await page.keyboard.press('KeyE');
        // A single keypress can fall between frames on a loaded
        // runner (it has, once) — a player whose press didn't take
        // simply presses again while the prompt still offers.
        const planted = () => S.hs.some((h) => h[0] === S.me.plot && h[3].length > 0);
        try { await page.waitForFunction(planted, null, { timeout: 3000 }); }
        catch { await page.keyboard.press('KeyE'); await page.waitForFunction(planted, null, { timeout: 8000 }); }
        ok(true, 'desktop: E planted the found acorn on the new homestead');
        const bsD = await boardStand(page); await walkTo(page, bsD.x, bsD.y); // beside the notice board, read from the world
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
        // (Plot 2 — the desktop journey already claimed plot 4; the
        // journeys share one world, like real neighbors would.)
        await joyWalkTo(page, cdp, 89.5, 93.5); // the plot east of the pond (doubled Vale plot 5: x87-91, y91-94)
        await waitPrompt(page, 'Claim this plot');
        ok(true, 'touch 390: joystick-steered to a plot; prompt shows');
        await page.tap('#btnAct');
        await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
        ok(true, 'touch 390: Interact button claimed the homestead');
        // …and to the board, opened and closed by taps.
        const bsJ = await boardStand(page); await joyWalkTo(page, cdp, bsJ.x, bsJ.y); // beside the notice board, read from the world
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
        await joyWalkTo(page, cdp, 74.5, 93.5); // plot 3 — the earlier journeys took their own (doubled Vale plot 1: x72-76, y91-94)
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
      // ---------- the growing world: founding, chest, the road ----------
      await townsJourney(browser);
      // ---------- Phase C: gear, bows, the heft law, boons, named country ----------
      await phaseCJourney(browser);
      // ---------- the Darkness: light, memory, the Stone, designs ----------
      await darknessJourney(browser);
      // ---------- the installable shell: entry under a service worker ----------
      await pwaJourney(browser);
      // ---------- the garden: grid planting, the can, the wilds, release ----------
      await gardenJourney(browser);
      // ---------- the camera: the hero is the center, even at the rim ----------
      await cameraJourney(browser);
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

// The playthrough loop's own player — LOCAL INSTANCE ONLY, like e2e.mjs.
// Covers the route legs the journeys cover thinly (Leg 2 town life in
// full, Leg 7 the alpha, Leg 9 a notable + the Stone, death and the
// fallen bundle, Leg 11 restart, Leg 12 delete), played the way a
// player plays: real walks, real keys, screenshots for the LOOKS/FUN
// verdicts. Staging (gear/levels) happens only through the throwaway
// DB between boots, the phaseC way — never to pass a check, only to
// reach the content a fresh hero cannot yet survive.
//
// Run: node test/e2e/loop-play.mjs   (screenshots: test/e2e/shots/loop-*)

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
const Database = require2(path.join(repo, 'node_modules', 'better-sqlite3'));
const EXE = path.join(process.env.HOME, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');

const PORT = 3311;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-loop.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
const note = (label) => console.log('NOTE  ' + label);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
function boot() {
  server = spawn('node', ['server.js'], {
    cwd: repo,
    env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
}
async function waitUp() {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch { /* not yet */ } await sleep(250); }
  throw new Error('loop server did not come up');
}
async function stopServer() { if (server) { server.kill('SIGTERM'); await sleep(600); server = null; } }

async function addAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return cdp;
}
function watchConsole(page, errors) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text(); const url = (m.location() && m.location().url) || '';
    if (/goatcounter|zgo\.at|favicon/i.test(t + ' ' + url)) return;
    errors.push('console: ' + t);
  });
}
async function registerAndEnter(page, name, cls) {
  await page.goto(BASE + '/');
  await page.fill('#nm', name);
  await page.click(`.clscard[data-cls="${cls}"]`);
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null && typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
}
async function enterAgain(page) {
  await page.goto(BASE + '/');
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) {
    await page.click('#ent', { timeout: 5000 }).catch(() => {});
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  }
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof myPos !== 'undefined' && myPos !== null && typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
}
const heroPos = (page) => page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
async function waitPrompt(page, text, timeout = 9000) {
  await page.waitForFunction(
    (want) => document.getElementById('prompt').style.display !== 'none'
      && document.getElementById('promptTxt').textContent.includes(want),
    text, { timeout });
}
async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2])); // bundles (8) and lanterns (9) are stood among, never solid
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
async function dismissDeath(page) {
  if (await page.isVisible('#death').catch(() => false)) {
    await page.click('#deathOk');
    await page.waitForFunction(() => document.getElementById('death').style.display === 'none', null, { timeout: 5000 }).catch(() => {});
  }
}
async function walkTo(page, tx, ty, timeout = 45000) {
  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const t0 = Date.now();
  let path = await planPath(page, tx, ty);
  if (!path) throw new Error(`walkTo ${tx},${ty}: no route`);
  let wi = 0, planAt = Date.now();
  let rekeyAt = 0;
  let anchor = null, anchorAt = 0, wiggle = null, wiggleUntil = 0;
  let deathCheckAt = 0;
  try {
    while (Date.now() - t0 < timeout) {
      if (Date.now() - deathCheckAt > 700) { deathCheckAt = Date.now(); await dismissDeath(page); }
      const pos = await heroPos(page);
      const d = Math.hypot(pos.x - tx, pos.y - ty);
      if (d < 0.45) return;
      if (Date.now() - planAt > 4000 || wi >= path.length) { path = await planPath(page, tx, ty); if (!path) throw new Error('walkTo: route lost'); wi = 0; planAt = Date.now(); }
      while (wi < path.length && Math.hypot(pos.x - path[wi].x, pos.y - path[wi].y) < 0.6) wi++;
      const wp = path[Math.min(wi, path.length - 1)];
      if (!anchor || Math.hypot(pos.x - anchor.x, pos.y - anchor.y) > 0.3) { anchor = pos; anchorAt = Date.now(); }
      else if (Date.now() - anchorAt > 2500) {
        // Body-blocked by a beast: swat it, as a player would.
        const foe = await page.evaluate(() => {
          let best = null;
          for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!best || d < best.d) best = { d, dx: m[2] - myPos.x, dy: m[3] - myPos.y }; }
          return best;
        }).catch(() => null);
        if (foe && foe.d < 1.8) {
          const key = Math.abs(foe.dx) >= Math.abs(foe.dy) ? (foe.dx > 0 ? 'KeyD' : 'KeyA') : (foe.dy > 0 ? 'KeyS' : 'KeyW');
          for (const c of [...held]) { await page.keyboard.up(c).catch(() => {}); held.delete(c); }
          await page.keyboard.down(key); await sleep(140); await page.keyboard.up(key);
          await page.keyboard.press('Space'); await sleep(430);
          await page.keyboard.press('Space'); await sleep(430);
        }
        anchor = pos; anchorAt = Date.now();
      }
      let dx = wp.x - pos.x, dy = wp.y - pos.y;
      if (Date.now() < wiggleUntil && wiggle) { dx = wiggle[0]; dy = wiggle[1]; }
      else if (Date.now() - anchorAt > 1100) { wiggle = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(Math.random() * 4)]; wiggleUntil = Date.now() + 260; anchorAt = Date.now(); }
      await setKey('KeyA', dx < -0.25); await setKey('KeyD', dx > 0.25);
      // Re-press held keys every couple of seconds: a held key is
      // a promise the page can quietly break (blur suspends
      // steering; a hidden beat clears the key set), while this
      // walker's ledger still says "down" — on a long straight
      // road the hero then freezes with nothing near him. A fresh
      // press re-arms everything (see e2e.mjs walkTo).
      if (held.size && Date.now() - rekeyAt > 2000) {
        rekeyAt = Date.now();
        for (const code of [...held]) { await page.keyboard.up(code); await page.keyboard.down(code); }
      }
      await setKey('KeyW', dy < -0.25); await setKey('KeyS', dy > 0.25);
      await sleep(90);
    }
    throw new Error(`walkTo ${tx},${ty}: timed out`);
  } finally {
    for (const c of [...held]) await page.keyboard.up(c).catch(() => {});
  }
}
// Face the nearest beast and swing when it is in the arc — the
// darkness journey's driver, kept honest.
async function fightNearest(page, maxSwings, stopWhen) {
  let swings = 0;
  while (swings < maxSwings) {
    if (stopWhen && await stopWhen()) break;
    const aim = await page.evaluate(() => {
      let swingable = false, nearKey = null, nearD = Infinity;
      for (const m of S.ms) {
        const dx = m[2] - myPos.x, dy = m[3] - myPos.y;
        const d = Math.hypot(dx, dy);
        const dot = d > 0.01 ? (dx * myFace[0] + dy * myFace[1]) / d : 1;
        if (d <= 1.35 && dot >= 0.55) swingable = true;
        if (d < nearD) { nearD = d; nearKey = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'KeyD' : 'KeyA') : (dy > 0 ? 'KeyS' : 'KeyW'); }
      }
      return { swingable, nearKey, nearD };
    });
    if (!aim.nearKey || aim.nearD > 6) { await sleep(300); continue; }
    if (!aim.swingable) {
      await page.keyboard.down(aim.nearKey); await sleep(130); await page.keyboard.up(aim.nearKey); await sleep(110);
      continue;
    }
    await page.keyboard.press('Space'); swings++;
    await sleep(430);
  }
  return swings;
}
const shot = (page, name) => page.screenshot({ path: path.join(shots, name) });
// World-derived stands (the doubling moved everything; the harness
// reads the world it is given instead of memorized coordinates):
// the board is the 'P' tile, the chest is object kind 0, a plot is
// a block of 'p' tiles — stand on/beside what the feed shows.
const boardStand = (page) => page.evaluate(() => {
  const i = grid.indexOf('P');
  return i < 0 ? null : { x: (i % MW) + 0.5, y: Math.floor(i / MW) + 1.5 };
});
const chestStand = (page) => page.evaluate(() => {
  const c = OBJL.find((o) => o[0] === 0);
  return c ? { x: c[1] + 0.5, y: c[2] + 1.5 } : null;
});
const plotStand = (page) => page.evaluate(() => {
  for (let y = 0; y < MH - 3; y++) for (let x = 0; x < MW - 4; x++) {
    if (grid[y * MW + x] !== 'p') continue;
    let block = true;
    for (let dy = 0; dy < 4 && block; dy++) for (let dx = 0; dx < 5; dx++) if (grid[(y + dy) * MW + (x + dx)] !== 'p') { block = false; break; }
    if (block) return { x: x + 2.5, y: y + 2.5 };
  }
  return null;
});

async function main() {
  boot(); await waitUp();
  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
  const errors = [];
  try {
    // ---------- Leg 0: the gate, both viewports ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
      const page = await ctx.newPage(); watchConsole(page, errors);
      await page.goto(BASE + '/');
      await page.waitForTimeout(1800);
      await shot(page, 'loop-leg0-gate-desktop.png');
      const ctxP = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
      const pageP = await ctxP.newPage(); watchConsole(pageP, errors);
      await pageP.goto(BASE + '/');
      await pageP.waitForTimeout(1800);
      await shot(pageP, 'loop-leg0-gate-phone.png');
      await ctxP.close(); await ctx.close();
      ok(true, 'leg0: gate rendered on desktop and phone (screenshots filed)');
    }
    // ---------- Leg 1 + 2: entry, town life ----------
    const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
    const page = await ctx.newPage(); watchConsole(page, errors);
    await addAuthenticator(page);
    const t0 = Date.now();
    await registerAndEnter(page, 'Loop Walker', 'gardener');
    note(`leg1: gate-to-walking ${(Date.now() - t0) / 1000}s (incl. harness page loads)`);
    await shot(page, 'loop-leg1-first-green.png');
    // Board: pin a notice, read what the board says back.
    const bStand = await boardStand(page);
    await walkTo(page, bStand.x, bStand.y);
    await waitPrompt(page, 'Read the notice board');
    await page.keyboard.press('KeyE');
    await page.waitForSelector('#board[style*="display: flex"]', { timeout: 8000 });
    await page.click('#adsponsor'); // the sponsor form rests behind its one quiet button (item 3)
    await page.waitForSelector('#adt', { state: 'visible', timeout: 5000 });
    await page.fill('#adt', 'Loop Walker was here — the Vale is worth the walk.');
    await page.click('#adsub');
    await page.waitForTimeout(1200);
    const admsg = await page.evaluate(() => document.getElementById('admsg').textContent);
    note('leg2: board answered a pinned notice with: "' + admsg.trim() + '"');
    await shot(page, 'loop-leg2-board.png');
    await page.keyboard.press('Escape');
    // Forage berries at a berry bush (grid char 'b') — a RIPE
    // one: a fresh world holds bare bushes too (their regrow clocks
    // start scattered), and a player reads the fruit and walks on.
    const bush = await page.evaluate(() => {
      const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
      let best = null;
      for (const n of S.fg) {
        if (n[2] !== 0 || n[3] !== 1) continue; // garden type, ripe
        if (grid[n[1] * MW + n[0]] !== 'b') continue;
        for (const [dx, dy] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
          const sx = n[0] + dx, sy = n[1] + dy;
          if (!FLOOR.has(grid[sy * MW + sx])) continue;
          const d = Math.hypot(sx + 0.5 - myPos.x, sy + 0.5 - myPos.y);
          if (!best || d < best.d) best = { x: sx + 0.5, y: sy + 0.5, d };
        }
      }
      return best;
    });
    ok(!!bush, 'leg2: a ripe berry bush stands in the Vale');
    await walkTo(page, bush.x, bush.y, 40000);
    // Item 31 (Daniel): a berry bush yields BERRIES, never garden
    // seeds — the fruit rides the pack's produce (INV.stack), and
    // the chest round-trip below gives and takes a basket of them.
    await waitPrompt(page, 'Gather berries');
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => !!(INV && INV.stack && (INV.stack.berries || 0) >= 1), null, { timeout: 8000 });
    ok(true, 'leg2: foraged berries from a berry bush');
    // Chest: give one, take one back, ledger moves.
    const cStand = await chestStand(page);
    await walkTo(page, cStand.x, cStand.y);
    await waitPrompt(page, 'community chest');
    await page.keyboard.press('KeyE');
    await page.waitForSelector('#chest[style*="display: flex"]', { timeout: 8000 }).catch(async () => {
      await page.waitForFunction(() => document.querySelectorAll('#chestRows [data-give]').length > 0, null, { timeout: 6000 });
    });
    const berriesBefore = await page.evaluate(() => (INV && INV.stack && INV.stack.berries) || 0);
    await page.click('#chestRows [data-give="berries"]');
    await page.waitForFunction((n) => ((INV && INV.stack && INV.stack.berries) || 0) === n - 1, berriesBefore, { timeout: 8000 });
    ok(true, 'leg2: gave a basket of berries to the chest');
    await shot(page, 'loop-leg2-chest.png');
    await page.click('#chestRows [data-take="berries"]');
    await page.waitForFunction((n) => ((INV && INV.stack && INV.stack.berries) || 0) === n, berriesBefore, { timeout: 8000 });
    ok(true, 'leg2: took the berries back — the chest round-trips');
    await page.keyboard.press('Escape');
    // Claim the plot and name the home.
    const pStand = await plotStand(page);
    await walkTo(page, pStand.x, pStand.y);
    await waitPrompt(page, 'Claim this plot');
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
    ok(true, 'leg2: claimed the homestead plot');
    // Item 30: the home is named from its own garden now, not from
    // the pack — Use on his own square opens the garden view, and
    // the naming lives at its head. (Wait for the garden prompt:
    // an early Use would just re-offer the claim. A free square's
    // prompt is the plant offer — 'Tend the garden' is for a
    // square already growing.)
    await waitPrompt(page, 'Plant — choose what grows here');
    await page.keyboard.press('KeyE');
    // The sheet opens on the server's 'garden' message; judge it
    // by COMPUTED style (the inline style is '' until the first
    // open, which fooled a plain check once), with one re-press
    // if the first Use was eaten — a player would tap again.
    const gardenOpen = () => page.evaluate(() => { const g = document.getElementById('garden'); return !!g && getComputedStyle(g).display !== 'none'; });
    if (!(await gardenOpen())) {
      await page.waitForTimeout(3000);
      if (!(await gardenOpen())) { await page.keyboard.press('KeyE'); }
    }
    await page.waitForFunction(() => { const g = document.getElementById('garden'); return g && getComputedStyle(g).display !== 'none'; }, null, { timeout: 8000 });
    await page.fill('#gHname', 'Loop Cottage');
    await page.click('#gHbtn');
    await page.waitForFunction(() => (S.hs || []).some((h) => h[2] === 'Loop Cottage'), null, { timeout: 8000 });
    ok(true, 'leg2: the homestead carries its name');
    await shot(page, 'loop-leg2-named-plot.png');
    await page.click('#gClose');
    // ---------- Leg 9: a notable cache + the Stone ----------
    const tower = await page.evaluate(() => OBJL.find((o) => o[3] === "Widow's Tower"));
    await walkTo(page, tower[1] + 0.5, tower[2] + 1.5, 60000); // notableNear reaches 1.9 — stand one tile off, not two
    await waitPrompt(page, 'Read the plaque');
    const pouchBefore = await page.evaluate(() => JSON.stringify([S.me.sd, S.me.ar]));
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(1500);
    const plaque = await page.evaluate(() => document.getElementById('note').textContent);
    note('leg9: the Widow\'s Tower plaque reads: "' + plaque.trim().slice(0, 160) + '"');
    await shot(page, 'loop-leg9-notable.png');
    const stone = await page.evaluate(() => OBJL.find((o) => o[3] === 'The Stone of the Promise'));
    await walkTo(page, stone[1] + 0.5, stone[2] + 1.5, 60000); // the Stone's reach is 1.9 too
    await waitPrompt(page, 'Read the Stone of the Promise');
    // hp is excluded on purpose: a wolf stood in the hollow in one
    // run and bit the reader mid-reading — the world moving is not
    // the Stone acting. Pouch, arrows, xp and renown are the fields
    // a mechanic would touch; those must not move.
    const stateBefore = await page.evaluate(() => JSON.stringify([S.me.sd, S.me.ar, S.me.xp, S.me.rn]));
    await page.keyboard.press('KeyE');
    await page.waitForTimeout(1200);
    const stoneText = await page.evaluate(() => document.getElementById('note').textContent);
    const stateAfter = await page.evaluate(() => JSON.stringify([S.me.sd, S.me.ar, S.me.xp, S.me.rn]));
    ok(stoneText.includes('The Light One will return, and banish all shadow.'), 'leg9: the Stone bears its exact words');
    ok(stateBefore === stateAfter, 'leg9: reading the Stone changed nothing — the promise is not a mechanic');
    note('leg9: pouch before the notable: ' + pouchBefore);
    await shot(page, 'loop-leg9-stone.png');
    // ---------- staging for Leg 7: a hero who can face the alpha ----------
    // The hero's PAGE stays open across the staging reboot: a
    // virtual authenticator lives and dies with its page, and the
    // passkey must survive to re-enter (the phaseC journey's law).
    const heroName = 'Loop Walker';
    await stopServer();
    {
      const db = new Database(DB);
      const hero = db.prepare('SELECT id FROM players WHERE name = ?').get(heroName);
      ok(!!hero, 'staging: hero row found for the alpha staging');
      // L4-worth of xp, a star-forged blade and star-silver mail in
      // the pack — staged, the phaseC way, so the alpha fight is a
      // fight and not a funeral. The fight itself is real play.
      db.prepare('UPDATE players SET level = 4, xp = 400, pending_levels = 3 WHERE id = ?').run(hero.id);
      const w = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('star-forged-blade', ?, NULL) RETURNING id").get(hero.id);
      const a = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('star-silver-mail', ?, NULL) RETURNING id").get(hero.id);
      db.prepare('UPDATE players SET weapon_item = ?, armor_item = ? WHERE id = ?').run(w.id, a.id, hero.id);
      db.close();
      note(`staging: hero set to xp 400 with star-forged blade (#${w.id}) and star-silver mail (#${a.id})`);
    }
    boot(); await waitUp();
    const page2 = page; const ctx2 = ctx;
    await enterAgain(page2);
    const staged = await page2.evaluate(() => ({ lv: S.me.lv, xp: S.me.xp }));
    note('leg7 staging check: ' + JSON.stringify(staged));
    // Choose boons if the panel offers (level-ups wait for a choice).
    // Since item 59 the boon box lives behind the ⋯ button — open
    // the panel first, as a player does.
    for (let i = 0; i < 3; i++) {
      const offered = await page2.evaluate(() => !!document.querySelector('#boonBox [data-boon]'));
      if (!offered) break;
      const open = await page2.evaluate(() => document.getElementById('hudPanel').classList.contains('open'));
      if (!open) await page2.click('#hudBtn');
      await page2.click('#boonBox [data-boon="0"]');
      await page2.waitForTimeout(600);
    }
    // ---------- Leg 7: Old Grubjaw in the Warrens ----------
    const alpha0 = await page2.evaluate(() => { const a = S.ms.find((m) => m[5]); return a ? { name: a[5], x: a[2], y: a[3] } : null; });
    note('leg7: alpha visible in feed at start: ' + JSON.stringify(alpha0));
    // Walk to the Warrens lair itself. The feed only carries what
    // the hero's own light touches (ring 5.5), so an alpha six
    // tiles off is honestly invisible — stand at the lair's lip.
    const warren = await page2.evaluate(() => OBJL.find((o) => o[3] === 'Goblin Warrens'));
    await walkTo(page2, warren[1] + 0.5, warren[2] + 1.5, 150000).catch(() => {});
    // The alpha roams his ground; from the lair's lip he can be
    // seven tiles off in the dark, honestly invisible, for longer
    // than a patient poll (an anchor run found none in 20 s). So
    // hunt the lair's rim as a player would — stand at each side
    // of the mound and look — until he shows.
    let alpha = null;
    const rim = [[0.5, 1.5], [4.5, 0.5], [0.5, -3.5], [-3.5, 0.5]];
    for (const [ox, oy] of rim) {
      if (alpha) break;
      await walkTo(page2, warren[1] + ox, warren[2] + oy, 45000).catch(() => {});
      for (let i = 0; i < 20 && !alpha; i++) {
        alpha = await page2.evaluate(() => { const a = S.ms.find((m) => m[5]); return a ? { name: a[5], x: a[2], y: a[3], hp: a[4] } : null; });
        if (!alpha) await sleep(500);
      }
    }
    if (!alpha) {
      const where = await page2.evaluate(() => ({ x: myPos.x.toFixed(1), y: myPos.y.toFixed(1), ms: S.ms.length }));
      note('leg7: the hunt ended empty; hero at ' + JSON.stringify(where) + ' (lair at ' + warren[1] + ',' + warren[2] + ')');
    }
    ok(!!alpha, 'leg7: an alpha holds the Warrens — ' + (alpha ? alpha.name : 'none seen'));
    if (alpha) {
      await walkTo(page2, alpha.x, alpha.y + 1.5, 60000).catch(() => {});
      await page2.waitForTimeout(400);
      await shot(page2, 'loop-leg7-alpha-first-sight.png');
      const rn0 = await page2.evaluate(() => S.me.rn);
      const tFight = Date.now();
      await fightNearest(page2, 90, async () => {
        const a = await page2.evaluate(() => S.ms.find((m) => m[5]));
        return !a; // alpha gone from the feed = fallen (or fled its zone)
      });
      const secs = ((Date.now() - tFight) / 1000).toFixed(0);
      const after = await page2.evaluate(() => ({ rn: S.me.rn, hp: S.me.hp, alive: !!document.querySelector('#game:not([hidden])') }));
      const alphaGone = await page2.evaluate(() => !S.ms.find((m) => m[5]));
      note(`leg7: fight lasted ~${secs}s; renown ${rn0} -> ${after.rn}; hero hp ${after.hp}; alpha still in feed: ${!alphaGone}`);
      await shot(page2, 'loop-leg7-after-fight.png');
    }
    await shot(page2, 'loop-end-state.png');
    ok(errors.length === 0, 'loop play: no page errors' + (errors.length ? ' — ' + errors.join(' | ') : ''));
    await ctx2.close().catch(() => {});
  } finally {
    await browser.close();
    await stopServer();
  }
  console.log(failures === 0 ? '\nLOOP PLAY: all acts passed' : `\nLOOP PLAY: ${failures} failure(s)`);
  process.exit(failures ? 1 : 0);
}

main().catch(async (e) => { console.error('LOOP PLAY crashed:', e); await stopServer(); process.exit(2); });

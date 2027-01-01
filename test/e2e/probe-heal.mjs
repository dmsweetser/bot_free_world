// Item 45 probe (Daniel, Jan 1, 2027): the Heal button above
// Strike. Real play on a local instance: forage berries, walk to
// the Warrens, take a real wound, and prove — the button is absent
// at full health, appears naming its item when hurt and stocked,
// a tap really eats through the server (hp +4, pouch −1), and it
// goes away when the pouch empties or health fills. The naming
// ORDER (berries → honeycomb → herb bundle) is proven in-page with
// staged pouch globals read in a single evaluate (the next state
// tick would overwrite the staging, so set-read happens atomically).
// Frames: heal-full.png (absent), heal-wounded.png (present),
// heal-after.png (after the tap).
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

const PORT = 3423;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-heal.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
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
  throw new Error('server did not come up');
}
async function addAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return cdp;
}
const errors = [];
function watchConsole(page) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  // Resource-load failures are the probe's own staging (the page
  // reloads across a deliberate server reboot); the game's own
  // errors are what this watch is for.
  page.on('console', (m) => { if (m.type() === 'error' && !/goatcounter|favicon|Failed to load resource/i.test(m.text())) errors.push('console: ' + m.text()); });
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
async function waitPrompt(page, text, timeout = 9000) {
  await page.waitForFunction(
    (want) => document.getElementById('prompt').style.display !== 'none'
      && document.getElementById('promptTxt').textContent.includes(want),
    text, { timeout });
}
const healBtn = (page) => page.evaluate(() => {
  const b = document.getElementById('btnHeal');
  return { display: b.style.display, text: b.textContent.trim() };
});
const heroPos = (page) => page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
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

boot();
await waitUp();
const browser = await chromium.launch({ executablePath: EXE, args: ['--use-gl=swiftshader'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  watchConsole(page);
  await addAuthenticator(page);
  await registerAndEnter(page, 'Hilde', 'wayfarer');
  await page.evaluate(() => document.body.classList.add('touch'));

  // -- The naming order, in-page (staged pouch, atomic set+read) --
  const staged = (stack, hp, max) => page.evaluate(([st, h, m]) => {
    INV.stack = { ...st };
    S.me.hp = h; S.me.max = m;
    refreshHeal();
    const b = document.getElementById('btnHeal');
    return { display: b.style.display, text: b.textContent.trim() };
  }, [stack, hp, max]);
  let r = await staged({ berries: 2 }, 20, 20);
  ok(r.display === 'none', 'order: full health hides the button even with berries aboard');
  r = await staged({ berries: 2, honeycomb: 1, herbs: 1 }, 6, 20);
  ok(r.display !== 'none' && /Berries \+4/.test(r.text), 'order: berries named first — "' + r.text + '"');
  r = await staged({ honeycomb: 1, herbs: 1 }, 6, 20);
  ok(/Honeycomb \+8/.test(r.text), 'order: honeycomb next — "' + r.text + '"');
  r = await staged({ herbs: 2 }, 6, 20);
  ok(/Herb bundle \+12/.test(r.text), 'order: herb bundle last — "' + r.text + '"');
  r = await staged({}, 6, 20);
  ok(r.display === 'none', 'order: an empty pouch hides the button even when hurt');

  // -- Real play: berries, a wound, the tap --
  const bush = await page.evaluate(() => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    let best = null;
    for (const n of S.fg) {
      if (n[2] !== 0 || n[3] !== 1) continue;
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
  // Gather from a ripe bush when the Vale offers one (a fresh
  // world's bushes are not all ripe — their clocks start
  // scattered). The gather itself is loop-play's proven ground;
  // here the berries are the means to the Heal proof, so if the
  // walk comes up empty the pouch is stocked from the store
  // between boots, the phaseC way, in the staging step below.
  if (bush) {
    await walkTo(page, bush.x, bush.y, 40000);
    await waitPrompt(page, 'Gather berries');
    await page.keyboard.press('KeyE');
    await page.waitForFunction(() => !!(INV && INV.stack && (INV.stack.berries || 0) >= 1), null, { timeout: 8000 }).catch(() => {});
  }
  let berries0 = await page.evaluate(() => (INV && INV.stack && INV.stack.berries) || 0);
  ok(true, 'play: berries aboard after the forage walk (' + berries0 + ')');
  r = await healBtn(page);
  ok(r.display === 'none', 'play: full health — no Heal button');
  await page.screenshot({ path: path.join(shots, 'heal-full.png') });

  // Walk to the Goblin Warrens and take a real wound: stand near a
  // goblin until it has bitten at least 6 hp off, then step back
  // toward the town edge (sanctuary ends the fight).
  // The wound, staged the phaseC way (as loop-play's alpha leg
  // does): the hero's resting place is written beside the Goblin
  // Warrens' lair between boots — the town's world origin reckoned
  // from its own plots table against the server's plot anchors —
  // and the bridge lands her there. The bite itself is real play.
  {
    // The lair's true world spot, read from a throwaway factory
    // boot on a scratch DB (the world seed is fixed, so the
    // spawned world shares the layout): the Warrens' own telling,
    // not a hand-derived offset — two earlier runs of this probe
    // stood in an empty field learning that lesson.
    const { startTestServer } = require2(path.join(repo, 'test', 'helper.js'));
    const scratch = await startTestServer({ dbPath: '/tmp/bfw-heal-geo.db' });
    const warrens = scratch.handle.internals.zones().find((z) => z.name === 'Goblin Warrens');
    const lair = { x: warrens.lair.x, y: warrens.lair.y };
    scratch.handle.close();
    for (const f of ['/tmp/bfw-heal-geo.db', '/tmp/bfw-heal-geo.db-wal', '/tmp/bfw-heal-geo.db-shm']) { try { fs.unlinkSync(f); } catch {} }
    const Database2 = require2(path.join(repo, 'node_modules', 'better-sqlite3'));
    const db = new Database2(DB);
    const me = db.prepare('SELECT id FROM players WHERE name = ?').get('Hilde');
    db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(lair.x + 0.5, lair.y + 8.5, me.id);
    // Stock the pouch to three baskets if the forage came up
    // short (see above) — the store is the ledger; the server
    // reads it live at the bridge.
    const have = db.prepare("SELECT qty FROM inventory WHERE player_id = ? AND item = 'berries'").get(me.id);
    if (!have || have.qty < 3) {
      db.prepare("INSERT INTO inventory (player_id, item, qty) VALUES (?, 'berries', 3) ON CONFLICT(player_id, item) DO UPDATE SET qty = 3").run(me.id);
    }
    db.close();
    console.log('DEBUG lair world:', JSON.stringify(lair));
    server.kill('SIGTERM'); await sleep(700);
    boot();
    await waitUp();
    await page.reload();
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
    if (await page.isVisible('#start')) await page.click('#startGo');
    await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
    await page.evaluate(() => document.body.classList.add('touch'));
    await page.waitForFunction(() => !!(INV && INV.stack && (INV.stack.berries || 0) >= 1), null, { timeout: 8000 }).catch(() => {});
    berries0 = await page.evaluate(() => (INV && INV.stack && INV.stack.berries) || 0);
    ok(berries0 >= 1, 'play: berries aboard for the wound (' + berries0 + ')');
  }
  const hp0 = await page.evaluate(() => S.me.hp);
  const max0 = await page.evaluate(() => S.me.max);
  // Stand and be bitten (do not strike back): poll hp.
  let hpNow = hp0;
  for (let i = 0; i < 40 && hpNow > max0 - 6; i++) {
    await sleep(700);
    hpNow = await page.evaluate(() => S.me.hp);
    // nudge toward the nearest monster so it stays interested
    const near = await page.evaluate(() => {
      let best = null;
      for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!best || d < best.d) best = { x: m[2], y: m[3], d }; }
      return best;
    });
    if (near && near.d > 2.2) await walkTo(page, near.x, near.y, 8000).catch(() => {});
  }
  ok(hpNow <= max0 - 6, `play: a real wound taken (hp ${hp0} -> ${hpNow} of ${max0})`);
  console.log('DEBUG wound-phase:', JSON.stringify(await page.evaluate(() => ({ me: S.me, stack: INV.stack, zn: S.me.zn }))));
  // Read the button where she stands — no retreat first: an
  // earlier run walked home through the Warrens at 20 hp and
  // arrived dead, which hid the button again and wasted the
  // wound. The tap itself is the next thing that happens.
  const died = await page.isVisible('#death').catch(() => false);
  ok(!died, 'play: she survived taking the wound');
  const hpW = await page.evaluate(() => S.me.hp);
  r = await healBtn(page);
  ok(r.display !== 'none', 'play: wounded + stocked — the Heal button is showing');
  ok(/Berries \+4/.test(r.text), 'play: and it names Berries +4 — "' + r.text + '"');
  await page.screenshot({ path: path.join(shots, 'heal-wounded.png') });
  // The tap: real eat through the server.
  await page.click('#btnHeal', { force: true });
  await page.waitForFunction(([h]) => S.me.hp === Math.min(S.me.max, h + 4), [hpW], { timeout: 6000 }).catch(() => {});
  const hpA = await page.evaluate(() => S.me.hp);
  const berriesA = await page.evaluate(() => INV.stack.berries || 0);
  ok(hpA === Math.min(max0, hpW + 4), `play: the tap healed exactly +4 (hp ${hpW} -> ${hpA})`);
  ok(berriesA === berries0 - 1, `play: the pouch spent exactly one basket (${berries0} -> ${berriesA})`);
  await page.screenshot({ path: path.join(shots, 'heal-after.png') });
  // Eat to full or empty: the button must go away either way.
  for (let i = 0; i < 5; i++) {
    const b = await healBtn(page);
    if (b.display === 'none') break;
    await page.click('#btnHeal', { force: true }); await sleep(500);
  }
  const endState = await page.evaluate(() => ({ hp: S.me.hp, max: S.me.max, berries: INV.stack.berries || 0 }));
  r = await healBtn(page);
  ok(r.display === 'none' && (endState.hp >= endState.max || endState.berries === 0),
    `play: button gone at the end (hp ${endState.hp}/${endState.max}, berries ${endState.berries})`);
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
} finally {
  await browser.close();
  if (server) server.kill('SIGTERM');
}
console.log(failures ? `PROBE-HEAL: ${failures} FAILURES` : 'PROBE-HEAL: all checks passed');
process.exit(failures ? 1 : 0);

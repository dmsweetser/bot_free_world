// The playthrough loop's endings — LOCAL INSTANCE ONLY, like e2e.mjs.
// Leg 11 (restart), Leg 12 (delete), and the death-and-bundle road,
// played on throwaway heroes the way a player walks them.
//
// Run: node test/e2e/loop-endings.mjs (screenshots: shots/loop-*)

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
const EXE = process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome';
const PORT = 3312;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-loop-end.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
const note = (label) => console.log('NOTE  ' + label);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn('node', ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

async function addAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return cdp;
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
async function planPath(page, tx, ty) {
  // Two passes. Four directions first — roads and open ground, the
  // routes a player reads — because an all-diagonal map shortcuts
  // through dense forest, where the circle-collision walker crawls
  // (the towns road-walk lost 150 s in a tree maze west of Miller's
  // Hollow). Eight directions only as the fallback: the hero moves
  // continuously and slips diagonal corners between trees, so a
  // pocket a 4-dir map calls sealed can still be stood in and left
  // (run 7's gathered hero, Dec 31 loop).
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2])); // bundles (8) and lanterns (9) are stood among, never solid
    const sx = Math.floor(myPos.x), sy = Math.floor(myPos.y);
    const key = (x, y) => x + ',' + y;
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
async function walkTo(page, tx, ty, timeout = 60000) {
  // The loop-play walker, borrowed whole (stall anchor, wiggle,
  // swat a body-blocking beast) — except its death dismissal:
  // endings reads its death screens itself, so nothing here
  // taps them away.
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
  try {
    while (Date.now() - t0 < timeout) {
      const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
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
const shot = (page, name) => page.screenshot({ path: path.join(shots, name) });
// A plot stand, read from the world itself (a 5x4 block of 'p'
// tiles) — the doubling moved every memorized coordinate.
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
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch { /* not yet */ } await sleep(250); }
  const browser = await chromium.launch({ executablePath: EXE, headless: true, args: ['--no-sandbox'] });
  try {
    // ---------- death and the fallen bundle ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
      const page = await ctx.newPage();
      await addAuthenticator(page);
      await registerAndEnter(page, 'Loop Fallen', 'wayfarer');
      // Earn a pouch worth spilling: garden seeds from a ripe bush.
      // A ripe berry bush with solid ground beside it. Ripeness is
      // staggered from world-gen, so poll a while — a fresh world
      // may not have a ripe bush in its first minute. And the
      // greedy walker cannot path everywhere: keep the three
      // nearest stands and take the first it can reach (a run
      // stalled 45 s against a stand the walker could not round
      // to — Dec 31 loop).
      // The doubled country is wide: a ripe bush may stand far
      // off, and ripeness staggers in — so wait for a stand within
      // a fair walk (50 tiles) and give the walk real time. (Two
      // runs died here on patience, not on the world: one found no
      // stand inside 30 s of walking, one found only far ones.)
      let stands = [];
      for (let t = 0; t < 48 && !stands.length; t++) {
        stands = await page.evaluate(() => {
          const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
          const out = [];
          for (const n of S.fg) {
            if (n[2] !== 0 || n[3] !== 1 || grid[n[1] * MW + n[0]] !== 'b') continue;
            for (const [dx, dy] of [[0, 1], [1, 0], [-1, 0], [0, -1]]) {
              const sx = n[0] + dx, sy = n[1] + dy;
              if (!FLOOR.has(grid[sy * MW + sx])) continue;
              out.push({ x: sx + 0.5, y: sy + 0.5, d: Math.hypot(sx + 0.5 - myPos.x, sy + 0.5 - myPos.y) });
            }
          }
          return out.filter((s) => s.d <= 50).sort((a, b) => a.d - b.d).slice(0, 5);
        });
        if (!stands.length) await sleep(5000);
      }
      if (!stands.length) throw new Error('no ripe berry bush within a fair walk appeared in 4 minutes');
      let bush = null;
      for (const s of stands) {
        try { await walkTo(page, s.x, s.y, 90000); bush = s; break; } catch { /* try the next stand */ }
      }
      if (!bush) throw new Error('no ripe bush stand was reachable');
      await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('Gather garden seeds'), null, { timeout: 9000 });
      await page.keyboard.press('KeyE');
      await page.waitForFunction(() => (S.me.sd || [0, 0, 0, 0])[1] >= 1, null, { timeout: 8000 });
      ok(true, 'bundle: the hero carries a seed worth spilling');
      // Hunt the NEAREST death, not the farthest: the doubled
      // country made the old staging (walk the whole way to the
      // Wolfwood lair) a lottery — the walker soaks bites without
      // fighting back, dies mid-road, wakes at the green INSIDE
      // the same walkTo, and dies again with an empty pouch, so
      // the leg ended up reading the second death's bundle and
      // text (Dec 31 loop, runs 5–6). So: walk west in short
      // chunks toward the Wolfwood; the moment a beast is in the
      // feed, go to IT and stand; the moment the death screen
      // shows, stop — that first fall is the leg's fall.
      const wolf = await page.evaluate(() => OBJL.find((o) => o[3] === 'Wolfwood'));
      // The walk's heart is the stand SOUTH of the lair mound —
      // the lair's own tile is solid ground (an object stands
      // there), so aiming at the mound itself reads "no route"
      // forever and the hero never takes a step (run 9's lesson).
      const heart = { x: wolf[1] + 0.5, y: wolf[2] + 1.5 };
      const deathShown = () => page.evaluate(() => document.getElementById('death').style.display === 'flex').catch(() => false);
      for (let seek = 0; seek < 14; seek++) {
        if (await deathShown()) break;
        const near = await page.evaluate(() => { let b = null; for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!b || d < b.d) b = { x: m[2], y: m[3], d }; } return b; });
        const hpNow = await page.evaluate(() => ({ x: myPos.x.toFixed(1), y: myPos.y.toFixed(1), hp: S.me.hp }));
        note(`bundle seek ${seek}: hero at ${hpNow.x},${hpNow.y} hp ${hpNow.hp}; nearest beast ${near ? near.d.toFixed(1) + ' tiles' : 'none in feed'}`);
        if (near && near.d > 1.2) { await walkTo(page, near.x, near.y, 12000).catch((e) => note('bundle seek walk (to beast) failed: ' + e.message)); }
        else if (near) { await sleep(4000); } // beside a beast: stand and be bitten
        else { await walkTo(page, heart.x, heart.y, 12000).catch((e) => note('bundle seek walk (west) failed: ' + e.message)); } // a chunk west, then look again
      }
      // The server wakes the fallen at the green the instant they
      // fall — only the death SCREEN waits for its click — so the
      // fall's place cannot be read from the hero afterwards. The
      // bundle itself is the record: it stands in the object list
      // under the hero's name. (A first telling read the woken
      // hero's position as the fall's and looked for the bundle
      // beside the green — Dec 31 loop.)
      await page.waitForSelector('#death[style*="display: flex"]', { timeout: 90000 });
      ok(true, 'bundle: the hero fell in the wild country');
      // If the road killed him twice, two bundles bear his name:
      // the seeded one lies at the FIRST fall — the deepest point
      // he reached — so take the bundle farthest from where he
      // woke (the green), not whichever the list offers first.
      const fellAt = await page.evaluate((nm) => {
        const bs = OBJL.filter((o) => o[0] === 8 && o[3] === nm);
        if (!bs.length) return null;
        bs.sort((a, b) => (Math.hypot(b[1] - myPos.x, b[2] - myPos.y) - Math.hypot(a[1] - myPos.x, a[2] - myPos.y)));
        return { x: bs[0][1], y: bs[0][2] };
      }, 'Loop Fallen');
      if (!fellAt) {
        const diag = await page.evaluate(() => ({ kind8: OBJL.filter((o) => o[0] === 8), objTotal: OBJL.length, sd: S.me.sd }));
        let dbB = 'unread';
        try { const db = new Database(DB, { readonly: true }); dbB = JSON.stringify(db.prepare('SELECT owner_name, x, y FROM bundles').all()); db.close(); } catch (e) { dbB = 'err ' + e.message; }
        throw new Error(`the fallen bundle is not in the object list; client kind8=${JSON.stringify(diag.kind8)} objTotal=${diag.objTotal} sd=${JSON.stringify(diag.sd)}; db bundles=${dbB}`);
      }
      const deathText = await page.evaluate(() => document.getElementById('death').textContent.replace(/\s+/g, ' ').trim());
      note('bundle: the death screen says: "' + deathText.slice(0, 220) + '"');
      await shot(page, 'loop-death-screen.png');
      const seedsAfterFall = await page.evaluate(() => (S.me.sd || [0, 0, 0, 0])[1]);
      await page.click('#deathOk');
      await page.waitForFunction(() => document.getElementById('death').style.display === 'none', null, { timeout: 8000 });
      const woke = await page.evaluate(() => ({ x: myPos.x, y: myPos.y, tn: S.me.tn }));
      note(`bundle: woke at ${woke.x.toFixed(1)},${woke.y.toFixed(1)} (${woke.tn}); garden seeds in pouch after the fall: ${seedsAfterFall}`);
      // Return to the fall and gather the bundle up. The bundle's
      // prompt answers only on its exact tile, and walkTo's arrival
      // radius can leave the hero one tile off — so settle onto the
      // tile itself before judging (Dec 31 loop).
      note(`bundle: the fall was at tile ${fellAt.x},${fellAt.y}`);
      // The road home crosses the same country that killed him,
      // and this walker does not fight: a fall on the way is
      // weather, not failure — dismiss it and walk again. (Run 6
      // timed out here, reset to the green by repeated falls.)
      for (let attempt = 0; attempt < 6; attempt++) {
        const d = await page.evaluate((t) => Math.hypot(myPos.x - t.x, myPos.y - t.y), { x: fellAt.x + 0.5, y: fellAt.y + 0.5 });
        if (d < 0.6) break;
        await walkTo(page, fellAt.x + 0.5, fellAt.y + 0.5, 60000).catch(() => {});
        if (await page.evaluate(() => document.getElementById('death').style.display === 'flex').catch(() => false)) {
          await page.click('#deathOk').catch(() => {});
          await page.waitForFunction(() => document.getElementById('death').style.display === 'none', null, { timeout: 8000 }).catch(() => {});
          note(`bundle: fell again on the road home (attempt ${attempt + 1}) — walking again`);
        }
      }
      for (let nudge = 0; nudge < 10; nudge++) {
        const t = await page.evaluate(() => ({ x: Math.floor(myPos.x), y: Math.floor(myPos.y) }));
        if (t.x === fellAt.x && t.y === fellAt.y) break;
        const key = Math.abs(fellAt.x + 0.5 - (t.x + 0.5)) >= Math.abs(fellAt.y + 0.5 - (t.y + 0.5))
          ? (fellAt.x > t.x ? 'KeyD' : 'KeyA') : (fellAt.y > t.y ? 'KeyS' : 'KeyW');
        await page.keyboard.down(key); await sleep(150); await page.keyboard.up(key); await sleep(120);
      }
      await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('fallen bundle'), null, { timeout: 9000 });
      ok(true, 'bundle: the fallen bundle waits where the hero fell, and offers itself');
      await shot(page, 'loop-bundle-waits.png');
      // The gather itself can be interrupted by the country — the
      // bundle waits among the wolves that felled him, and a hero
      // can fall again with his hand on it (an anchor run did).
      // Snatch, and if the country says no, come back and snatch
      // again, as a player would.
      let gatheredBack = false;
      for (let attempt = 0; attempt < 4 && !gatheredBack; attempt++) {
        if (attempt > 0) {
          if (await page.evaluate(() => document.getElementById('death').style.display === 'flex').catch(() => false)) {
            await page.click('#deathOk').catch(() => {});
            await page.waitForFunction(() => document.getElementById('death').style.display === 'none', null, { timeout: 8000 }).catch(() => {});
            note(`bundle: fell again at the gather (attempt ${attempt}) — returning for the bundle`);
          }
          await walkTo(page, fellAt.x + 0.5, fellAt.y + 0.5, 60000).catch(() => {});
          for (let nudge = 0; nudge < 10; nudge++) {
            const t = await page.evaluate(() => ({ x: Math.floor(myPos.x), y: Math.floor(myPos.y) }));
            if (t.x === fellAt.x && t.y === fellAt.y) break;
            const key = Math.abs(fellAt.x + 0.5 - (t.x + 0.5)) >= Math.abs(fellAt.y + 0.5 - (t.y + 0.5))
              ? (fellAt.x > t.x ? 'KeyD' : 'KeyA') : (fellAt.y > t.y ? 'KeyS' : 'KeyW');
            await page.keyboard.down(key); await sleep(150); await page.keyboard.up(key); await sleep(120);
          }
          await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('fallen bundle'), null, { timeout: 9000 }).catch(() => {});
        }
        await page.keyboard.press('KeyE');
        gatheredBack = await page.waitForFunction(() => (S.me.sd || [0, 0, 0, 0])[1] >= 1, null, { timeout: 8000 }).then(() => true).catch(() => false);
      }
      if (!gatheredBack) throw new Error('bundle: the gather never took, though the bundle waited');
      ok(true, 'bundle: the seed is back in the pouch — the road home is whole');
      await ctx.close();
    }
    // ---------- Leg 11: restart ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
      const page = await ctx.newPage();
      await addAuthenticator(page);
      await registerAndEnter(page, 'Loop Temp', 'gardener');
      const pStand = await plotStand(page);
      await walkTo(page, pStand.x, pStand.y);
      await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('Claim this plot'), null, { timeout: 9000 });
      await page.keyboard.press('KeyE');
      await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
      const plotBefore = await page.evaluate(() => S.me.plot);
      await page.click('#hudBtn').catch(async () => { await page.evaluate(() => document.getElementById('hudPanel').classList.add('open')); });
      await page.click('#tabMenu').catch(async () => { await page.evaluate(() => setHudTab('menu')); });
      await page.waitForSelector('#restartBtn', { state: 'visible', timeout: 8000 });
      const restartCopy = await page.evaluate(() => document.getElementById('restartBox').textContent.replace(/\s+/g, ' ').trim());
      note('leg11: the start-over copy reads: "' + restartCopy.slice(0, 200) + '"');
      await shot(page, 'loop-leg11-menu.png');
      await page.click('#restartBtn');
      await page.waitForSelector('#restartYes', { state: 'visible', timeout: 8000 });
      await page.click('#restartYes');
      // The same passkey lands in creation again.
      await page.waitForSelector('#gate:not([hidden])', { timeout: 15000 });
      ok(true, 'leg11: start over returned the hero to the gate, credential in hand');
      await page.fill('#nm', 'Loop Temp');
      await page.click('.clscard[data-cls="warden"]');
      await page.click('#reg');
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
      if (await page.isVisible('#start')) await page.click('#startGo');
      await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
      const fresh = await page.evaluate(() => ({ lv: S.me.lv, plot: S.me.plot, cls: S.me.cls }));
      ok(fresh.lv === 1 && fresh.plot === -1 && fresh.cls === 'warden', `leg11: the new life is a level-1 warden with no plot (was plot ${plotBefore})`);
      await ctx.close();
    }
    // ---------- Leg 12: delete ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
      const page = await ctx.newPage();
      await addAuthenticator(page);
      await registerAndEnter(page, 'Loop Gone', 'lorekeeper');
      await page.click('#hudBtn').catch(async () => { await page.evaluate(() => document.getElementById('hudPanel').classList.add('open')); });
      await page.click('#tabMenu').catch(async () => { await page.evaluate(() => setHudTab('menu')); });
      await page.waitForSelector('#delBtn', { state: 'visible', timeout: 8000 });
      const delCopy = await page.evaluate(() => document.getElementById('delBox').textContent.replace(/\s+/g, ' ').trim());
      note('leg12: the leaving copy reads: "' + delCopy.slice(0, 220) + '"');
      await page.click('#delBtn');
      await page.waitForSelector('#delYes', { state: 'visible', timeout: 8000 });
      await shot(page, 'loop-leg12-delete.png');
      await page.click('#delYes');
      await page.waitForSelector('#gate:not([hidden])', { timeout: 15000 });
      ok(true, 'leg12: deletion returned to the gate');
      // The same authenticator registers as a brand-new hero.
      await page.fill('#nm', 'Loop Gone');
      await page.click('.clscard[data-cls="lorekeeper"]');
      await page.click('#reg');
      await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
      if (await page.isVisible('#start')) await page.click('#startGo');
      await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
      const fresh = await page.evaluate(() => ({ lv: S.me.lv, rn: S.me.rn }));
      ok(fresh.lv === 1 && fresh.rn === 0, 'leg12: re-registration is a brand-new hero, nothing carried over');
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.kill('SIGTERM');
  }
  console.log(failures === 0 ? '\nLOOP ENDINGS: all acts passed' : `\nLOOP ENDINGS: ${failures} failure(s)`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error('LOOP ENDINGS crashed:', e); server.kill('SIGTERM'); process.exit(2); });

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
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const SOLID_OBJ = new Set(OBJL.map((o) => o[1] + ',' + o[2]));
    const sx = Math.floor(myPos.x), sy = Math.floor(myPos.y);
    const key = (x, y) => x + ',' + y;
    const prev = new Map([[key(sx, sy), null]]);
    const q = [[sx, sy]];
    while (q.length) {
      const [x, y] = q.shift();
      if (x === gx && y === gy) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, k = key(nx, ny);
        if (!prev.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && !SOLID_OBJ.has(k) && FLOOR.has(grid[ny * MW + nx])) { prev.set(k, [x, y]); q.push([nx, ny]); }
      }
    }
    if (!prev.has(key(gx, gy))) return null;
    const path = [];
    let cur = [gx, gy];
    while (cur) { path.push({ x: cur[0] + 0.5, y: cur[1] + 0.5 }); cur = prev.get(key(cur[0], cur[1])); }
    return path.reverse();
  }, [Math.floor(tx), Math.floor(ty)]);
}
async function walkTo(page, tx, ty, timeout = 60000) {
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
    while (Date.now() - t0 < timeout) {
      const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
      if (Math.hypot(pos.x - tx, pos.y - ty) < 0.45) return;
      if (Date.now() - planAt > 4000 || wi >= path.length) { path = await planPath(page, tx, ty); if (!path) throw new Error('walkTo: route lost'); wi = 0; planAt = Date.now(); }
      while (wi < path.length && Math.hypot(pos.x - path[wi].x, pos.y - path[wi].y) < 0.6) wi++;
      const wp = path[Math.min(wi, path.length - 1)];
      await setKey('KeyA', wp.x - pos.x < -0.25); await setKey('KeyD', wp.x - pos.x > 0.25);
      await setKey('KeyW', wp.y - pos.y < -0.25); await setKey('KeyS', wp.y - pos.y > 0.25);
      await sleep(90);
    }
    throw new Error(`walkTo ${tx},${ty}: timed out`);
  } finally {
    for (const c of [...held]) await page.keyboard.up(c).catch(() => {});
  }
}
const shot = (page, name) => page.screenshot({ path: path.join(shots, name) });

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
      let stands = [];
      for (let t = 0; t < 36 && !stands.length; t++) {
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
          return out.sort((a, b) => a.d - b.d).slice(0, 3);
        });
        if (!stands.length) await sleep(5000);
      }
      if (!stands.length) throw new Error('no ripe berry bush appeared in 3 minutes');
      let bush = null;
      for (const s of stands) {
        try { await walkTo(page, s.x, s.y, 30000); bush = s; break; } catch { /* try the next stand */ }
      }
      if (!bush) throw new Error('no ripe bush stand was reachable');
      await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('Gather garden seeds'), null, { timeout: 9000 });
      await page.keyboard.press('KeyE');
      await page.waitForFunction(() => (S.me.sd || [0, 0, 0, 0])[1] >= 1, null, { timeout: 8000 });
      ok(true, 'bundle: the hero carries a seed worth spilling');
      // Walk to the Wolfwood sign, then hunt the pack on foot: the
      // sign stands at the zone's edge and the dens sit deeper in —
      // a first run stood at the sign for 90 s, unmolested, outside
      // every wolf's aggro reach (Dec 31 loop). Seek the nearest
      // beast in the feed; failing that, walk toward the zone's
      // heart and look again.
      const wolf = await page.evaluate(() => OBJL.find((o) => o[3] === 'Wolfwood'));
      await walkTo(page, wolf[1] + 0.5, wolf[2] + 1.5, 90000).catch(() => {});
      const heart = { x: 28, y: 100 }; // the Wolfwood's heart in the rebuilt Vale (the client keeps no zone table)
      for (let seek = 0; seek < 6; seek++) {
        const near = await page.evaluate(() => { let b = null; for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!b || d < b.d) b = { x: m[2], y: m[3], d }; } return b; });
        if (near) { await walkTo(page, near.x, near.y, 25000).catch(() => {}); break; }
        if (heart) await walkTo(page, heart.x, heart.y, 30000).catch(() => {});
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
      const fellAt = await page.evaluate((nm) => { const b = OBJL.find((o) => o[0] === 8 && o[3] === nm); return b ? { x: b[1], y: b[2] } : null; }, 'Loop Fallen');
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
      await walkTo(page, fellAt.x + 0.5, fellAt.y + 0.5, 90000);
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
      await page.keyboard.press('KeyE');
      await page.waitForFunction(() => (S.me.sd || [0, 0, 0, 0])[1] >= 1, null, { timeout: 8000 });
      ok(true, 'bundle: the seed is back in the pouch — the road home is whole');
      await ctx.close();
    }
    // ---------- Leg 11: restart ----------
    {
      const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
      const page = await ctx.newPage();
      await addAuthenticator(page);
      await registerAndEnter(page, 'Loop Temp', 'gardener');
      await walkTo(page, 65.5, 74.5);
      await page.waitForFunction(() => document.getElementById('promptTxt').textContent.includes('Claim this plot'), null, { timeout: 9000 });
      await page.keyboard.press('KeyE');
      await page.waitForFunction(() => S.me.plot >= 0, null, { timeout: 8000 });
      const plotBefore = await page.evaluate(() => S.me.plot);
      await page.click('#menuBtn').catch(async () => { await page.evaluate(() => document.getElementById('menu').style.display = 'flex'); });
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
      await page.click('#menuBtn').catch(async () => { await page.evaluate(() => document.getElementById('menu').style.display = 'flex'); });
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

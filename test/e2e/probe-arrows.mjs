// Arrows in flight (Daniel, Jan 1, 2027): "make arrows bigger
// when they fire." The in-flight arrow was an ~8px diagonal dash
// drawn the same whatever its direction — too small to read at
// phone zoom. This probe fires a real bow on a local instance
// and catches the shaft mid-flight at phone width, east and
// north — run before and after the enlargement (tag = argv[2]).
// The firing spot is chosen from the client's own grid: a tile
// with a long clear line east and north, so the shaft lives its
// whole flight in the open (a shaft fired into a near tree dies
// in its first tick and is never drawn at all). Frames land as
// test/e2e/shots/arrows-<tag>-*.png.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');
const tag = process.argv[2] || 'after';
const PORT = 18791, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-arrows.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const spawnSrv = () => spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let srv = spawnSrv();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, label) => console.log((cond ? 'PASS' : 'FAIL') + '  ' + label);
let browser;
const errors = [];
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Archer');
  await page.click('.clscard[data-cls="wayfarer"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
  await sleep(400);
  // Find the firing spot from the client's own grid: floor tiles
  // only, no solid object, eleven clear tiles east and north.
  const spot = await page.evaluate(() => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const clear = (x, y, dx, dy, n) => {
      for (let i = 1; i <= n; i++) {
        const tx = x + dx * i, ty = y + dy * i;
        if (!FLOOR.has(grid[ty * MW + tx])) return false;
        if (OBJ_SOLIDS.has(tx + ',' + ty)) return false;
      }
      return true;
    };
    const cx0 = Math.floor(myPos.x), cy0 = Math.floor(myPos.y);
    let best = null, bestD = 1e9;
    for (let y = 5; y < MH - 12; y++) for (let x = 5; x < MW - 12; x++) {
      if (!FLOOR.has(grid[y * MW + x]) || OBJ_SOLIDS.has(x + ',' + y)) continue;
      if (!clear(x, y, 1, 0, 11) || !clear(x, y, 0, -1, 11)) continue;
      const d = (x - cx0) ** 2 + (y - cy0) ** 2;
      if (d < bestD) { bestD = d; best = { x: x + 0.5, y: y + 0.5 }; }
    }
    return best;
  });
  console.log('firing spot:', JSON.stringify(spot));
  ok(!!spot, 'an open firing spot was found on the client grid');
  // Stage the bow at the spot: short bow in hand, a full quiver,
  // seeded in the throwaway DB; the server restarts so its
  // memory agrees, and the resume bridge lands him there.
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Archer'").get();
  const bow = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('short-bow', ?, NULL)").run(me.id).lastInsertRowid;
  db.prepare('UPDATE players SET weapon_item = ?, last_x = ?, last_y = ? WHERE id = ?').run(bow, spot.x, spot.y, me.id);
  db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?)').run(me.id, 'arrow', 40);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && S.me.wd >= 0, null, { timeout: 10000 });
  await sleep(400);
  // No tap on the world: a tap is a move-order in this game and
  // would walk him off the surveyed spot. The resume bridge has
  // landed him on it — prove that before any firing.
  const landed = await page.evaluate((s) => ({ x: myPos.x, y: myPos.y, dx: Math.abs(myPos.x - s.x), dy: Math.abs(myPos.y - s.y) }), spot);
  console.log('landed at:', JSON.stringify(landed));
  ok(landed.dx < 0.6 && landed.dy < 0.6, 'the hero stands on the surveyed firing spot');
  const fire = async (dirKey, name) => {
    // the flight recorder: proof the shaft truly flew, and for
    // how long — screenshots alone can miss a 500ms flight.
    await page.evaluate(() => {
      window.__rec = [];
      const t0 = performance.now();
      // NB: bare S, never window.S — the client declares S with
      // `let`, so it lives in the global lexical scope and is
      // NOT a window property. (A window.S gate here once made
      // three probe runs swear no arrow ever flew.)
      const loop = () => { const pj = (typeof S !== 'undefined' && S && S.pj) || []; if (pj.length) window.__rec.push([Math.round(performance.now() - t0), pj.map((p) => p.slice())]); if (performance.now() - t0 < 2500) requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    });
    await page.keyboard.down(dirKey); await sleep(220); await page.keyboard.up(dirKey); await sleep(120);
    const aim = await page.evaluate(() => { const r = S.ps.find((p) => p[0] === myId); return { face: r ? r[7] : -1, x: +myPos.x.toFixed(2), y: +myPos.y.toFixed(2) }; });
    console.log(`${name}: firing from (${aim.x}, ${aim.y}), face index ${aim.face}`);
    await page.evaluate(() => { const b = document.getElementById('btnHit'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); });
    let caught = 0;
    for (let i = 0; i < 6; i++) {
      const n = await page.evaluate(() => (typeof S !== 'undefined' && S && S.pj) ? S.pj.length : 0);
      await page.screenshot({ path: `test/e2e/shots/arrows-${tag}-${name}-${i}-pj${n}.png` });
      if (n > 0) caught++;
      await sleep(30);
    }
    const rec = await page.evaluate(() => window.__rec || []);
    const span = rec.length ? rec[rec.length - 1][0] - rec[0][0] : 0;
    const heading = rec.length && rec[0][1][0].length > 3 ? typeof rec[0][1][0][3] : 'absent';
    console.log(`${name}: recorder saw the shaft in ${rec.length} frame(s) over ~${span}ms; screenshots with a live shaft: ${caught}; heading element: ${heading}`);
    return { frames: rec.length, span, caught, heading };
  };
  const east = await fire('KeyD', 'east');
  await sleep(900);
  const north = await fire('KeyW', 'north');
  ok(east.frames > 2, 'the eastward shaft flew and was recorded');
  ok(north.frames > 2, 'the northward shaft flew and was recorded');
  ok(east.caught > 0 || north.caught > 0, 'at least one screenshot caught a shaft mid-flight');
  if (tag === 'after') ok(east.heading === 'number' || north.heading === 'number', 'the feed carries the shaft heading (presentation only)');
  console.log('page errors:', JSON.stringify(errors));
} finally {
  if (browser) await browser.close();
  srv.kill();
}
console.log('PROBE-ARROWS DONE', tag);

// The zone circuit at fighting weight: a staged L5 hero with
// honest mid gear walks Wolfwood, the Hollow Webs, and the
// Troll's Hill, fighting what he meets — the loop's FUN judgment
// (pacing, danger, reward) with numbers, not vibes. Local only.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.join(here, 'shots');
const repo = '/home/hatch/workspace/bot_free_world';
const PORT = 3469;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-circuit.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function boot() {
  const srv = spawn('node', ['server.js'], {
    cwd: repo,
    env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
    stdio: 'pipe',
  });
  srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  return srv;
}
async function waitUp() { for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch {} await sleep(250); } throw new Error('no server'); }

async function planPath(page, tx, ty) {
  return page.evaluate(([gx, gy]) => {
    const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2]));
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
  const held = new Set();
  const setKey = async (code, down) => {
    if (down && !held.has(code)) { held.add(code); await page.keyboard.down(code); }
    if (!down && held.has(code)) { held.delete(code); await page.keyboard.up(code); }
  };
  const t0 = Date.now();
  let path = await planPath(page, tx, ty);
  if (!path) throw new Error(`walkTo ${tx},${ty}: no route`);
  let wi = 0, planAt = Date.now(), rekeyAt = 0;
  let anchor = null, anchorAt = 0, wiggle = null, wiggleUntil = 0;
  try {
    while (Date.now() - t0 < timeout) {
      const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
      if (Math.hypot(pos.x - tx, pos.y - ty) < 0.45) return true;
      if (Date.now() - planAt > 4000 || wi >= path.length) { path = await planPath(page, tx, ty); if (!path) throw new Error('walkTo: route lost'); wi = 0; planAt = Date.now(); }
      while (wi < path.length && Math.hypot(pos.x - path[wi].x, pos.y - path[wi].y) < 0.6) wi++;
      const wp = path[Math.min(wi, path.length - 1)];
      if (!anchor || Math.hypot(pos.x - anchor.x, pos.y - anchor.y) > 0.3) { anchor = pos; anchorAt = Date.now(); }
      else if (Date.now() - anchorAt > 2500) {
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
      await setKey('KeyW', dy < -0.25); await setKey('KeyS', dy > 0.25);
      if (held.size && Date.now() - rekeyAt > 2000) {
        rekeyAt = Date.now();
        await page.bringToFront().catch(() => {});
        for (const code of [...held]) { await page.keyboard.up(code); await page.keyboard.down(code); }
      }
      await sleep(90);
    }
    return false;
  } finally {
    for (const c of [...held]) await page.keyboard.up(c).catch(() => {});
  }
}
// Fight the nearest beast in the feed until it falls, the hero is
// badly hurt, or the clock runs out. Returns the tale of it.
async function fightNearest(page, label, maxMs = 60000) {
  const t0 = Date.now();
  const hp0 = await page.evaluate(() => S.me.hp);
  const rn0 = await page.evaluate(() => S.me.rn);
  let target = null;
  while (Date.now() - t0 < maxMs) {
    const st = await page.evaluate(() => {
      let best = null;
      for (const m of S.ms) { const d = Math.hypot(m[2] - myPos.x, m[3] - myPos.y); if (!best || d < best.d) best = { i: m[0], k: m[1], x: m[2], y: m[3], hp: m[4], a: m[5], d }; }
      return { best, hp: S.me.hp, dead: document.getElementById('death').style.display === 'flex' };
    });
    if (st.dead) return { label, result: 'the hero fell', hp0, hp1: 0, secs: ((Date.now() - t0) / 1000).toFixed(0) };
    if (st.hp <= hp0 * 0.3) return { label, result: 'broke off, badly hurt', hp0, hp1: st.hp, secs: ((Date.now() - t0) / 1000).toFixed(0) };
    if (!st.best) {
      if (target) break; // the beast we were fighting is gone from the feed: it fell (or fled beyond sight)
      await sleep(600); continue;
    }
    if (!target) target = st.best;
    if (st.best.i !== target.i && target) break; // our beast vanished; the nearest now is another
    target = st.best;
    if (st.best.d > 1.35) { await walkTo(page, st.best.x, st.best.y, 6000).catch(() => {}); continue; }
    // Face it and swing.
    const dx = st.best.x - (await page.evaluate(() => myPos.x)), dy = st.best.y - (await page.evaluate(() => myPos.y));
    const key = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'KeyD' : 'KeyA') : (dy > 0 ? 'KeyS' : 'KeyW');
    await page.keyboard.down(key); await sleep(130); await page.keyboard.up(key);
    await page.keyboard.press('Space');
    await sleep(480);
  }
  const hp1 = await page.evaluate(() => S.me.hp).catch(() => -1);
  const rn1 = await page.evaluate(() => S.me.rn).catch(() => -1);
  return { label, result: target ? `fought kind ${target.k}${target.a ? ' (' + target.a + ')' : ''}` : 'no beast found', hp0, hp1, rn: rn1 - rn0, secs: ((Date.now() - t0) / 1000).toFixed(0) };
}

let srv = boot(); await waitUp();
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(BASE + '/');
await page.fill('#nm', 'Circuit Rider');
await page.click('.clscard[data-cls="wayfarer"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });

// Stage fighting weight between boots: L5, a fen blade, ring mail,
// and a pocket of food — the phaseC way.
srv.kill('SIGTERM'); await sleep(700);
{
  const Database = createRequire(path.join(repo, 'noop.js'))('better-sqlite3');
  const db = new Database(DB);
  const hero = db.prepare('SELECT id FROM players WHERE name = ?').get('Circuit Rider');
  db.prepare('UPDATE players SET level = 5, xp = 460, pending_levels = 0 WHERE id = ?').run(hero.id);
  const w = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('bright-sword', ?, NULL) RETURNING id").get(hero.id);
  const a = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('ring-mail', ?, NULL) RETURNING id").get(hero.id);
  db.prepare('UPDATE players SET weapon_item = ?, armor_item = ? WHERE id = ?').run(w.id, a.id, hero.id);
  db.prepare("INSERT INTO inventory (player_id, item, qty) VALUES (?, 'berries', 4), (?, 'honeycomb', 2), (?, 'herbs', 2)").run(hero.id, hero.id, hero.id);
  db.close();
  console.log('staged L5 with bright-sword, ring-mail, and food');
}
srv = boot(); await waitUp();
await page.reload();
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }).catch(async () => { await page.click('#ent'); });
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && S.me.lv === 5, null, { timeout: 15000 });
console.log('re-entered at L5');

const lair = (name) => page.evaluate((n) => { const o = OBJL.find((q) => q[3] === n); return o ? { x: o[1] + 0.5, y: o[2] + 1.5 } : null; }, name);
// Walk toward a lair in chunks, stopping when the country names
// itself — the zone's edge, where a solo hero honestly hunts.
async function walkToZoneEdge(page, name, lairPos, timeout = 150000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const zn = await page.evaluate(() => S.me.zn);
    if (zn === name) return true;
    const pos = await page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
    if (Math.hypot(pos.x - lairPos.x, pos.y - lairPos.y) < 2) return true;
    await walkTo(page, lairPos.x, lairPos.y, 12000).catch(() => {});
    if (await page.evaluate(() => document.getElementById('death').style.display === 'flex').catch(() => false)) return false;
  }
  return false;
}
// Between zones, do what a player does: wake from a fall, then eat
// from the pack until the edge comes off the hurt.
async function recover(page) {
  if (await page.evaluate(() => document.getElementById('death').style.display === 'flex').catch(() => false)) {
    await page.click('#deathOk').catch(() => {});
    await sleep(500);
  }
  const hp = await page.evaluate(() => ({ hp: S.me.hp, max: S.me.max || 0 }));
  if (hp.max && hp.hp < hp.max * 0.75) {
    await page.click('#panelBtn').catch(() => {});
    await sleep(400);
    for (let i = 0; i < 5; i++) {
      const before = await page.evaluate(() => S.me.hp);
      const clicked = await page.evaluate(() => { const b = document.querySelector('[data-eat]'); if (b) { b.click(); return true; } return false; });
      if (!clicked) break;
      await sleep(500);
      const after = await page.evaluate(() => S.me.hp);
      if (after <= before) break;
    }
    await page.click('#drawerX').catch(() => {});
    const now = await page.evaluate(() => S.me.hp);
    console.log(`recover: ate back to ${now} hp`);
  }
}

// Wolfwood first.
let l = await lair('Wolfwood');
await walkToZoneEdge(page, 'Wolfwood', l);
console.log(JSON.stringify(await fightNearest(page, 'Wolfwood edge')));
await page.screenshot({ path: path.join(shots, 'circuit-wolfwood.png') });

await recover(page);
// Hollow Webs.
l = await lair('Hollow Webs');
await walkToZoneEdge(page, 'Hollow Webs', l);
console.log(JSON.stringify(await fightNearest(page, 'Hollow Webs edge')));
await page.screenshot({ path: path.join(shots, 'circuit-webs.png') });

await recover(page);
// The Troll's Hill.
l = await lair("The Troll's Hill");
await walkToZoneEdge(page, "The Troll's Hill", l);
console.log(JSON.stringify(await fightNearest(page, "The Troll's Hill edge", 90000)));
await page.screenshot({ path: path.join(shots, 'circuit-troll.png') });

await browser.close();
srv.kill();
console.log('CIRCUIT DONE');
process.exit(0);

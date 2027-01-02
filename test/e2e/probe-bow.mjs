// Bow beats probe (Daniel, Jan 1, 2027): the draw, the hold at
// full draw, the release, and the arrow just gone — captured at
// phone width from the game's own canvas at rAF time, so each
// frame is the beat it names. Facings: east (side), south
// (front), north (back). Usage: node probe-bow.mjs <tag>
// Env: BFW_DIR (repo to serve; default the main checkout).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const TAG = process.argv[2] || 'x';
const DIR = process.env.BFW_DIR || '/home/hatch/workspace/bot_free_world';
const PORT = 18793, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-bow.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const spawnSrv = () => spawn('node', ['server.js'], {
  cwd: DIR,
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let srv = spawnSrv();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
const errors = [];
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Bowman');
  await page.click('.clscard[data-cls="wayfarer"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Bowman'").get();
  const bow = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES ('short-bow', ?, NULL)").run(me.id).lastInsertRowid;
  db.prepare('UPDATE players SET weapon_item = ?, last_x = 78.5, last_y = 81.5 WHERE id = ?').run(bow, me.id);
  db.prepare("INSERT INTO inventory (player_id, item, qty) VALUES (?, 'arrows', 40)").run(me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(700);
  const face = async (key) => { await page.keyboard.down(key); await sleep(240); await page.keyboard.up(key); await sleep(200); };
  // Arm the beat recorder: copies the game canvas at the named
  // moments after the strike tap that follows.
  const armRecorder = () => page.evaluate(() => {
    const cv = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const beats = [[70, 'draw'], [160, 'full'], [245, 'release'], [430, 'gone']];
    const cap = { frames: {} };
    window.__bowCap = cap;
    const t0 = performance.now();
    const tick = () => {
      const t = performance.now() - t0;
      for (const [at, name] of beats) {
        if (t >= at && !cap.frames[name]) { try { cap.frames[name] = cv.toDataURL('image/png'); } catch {} }
      }
      if (t < 700) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.click(195, 422); // canvas focus at the hero's own feet — Space on a button is a click, not a swing
  await sleep(200);
  const shoot = async (label) => {
    await armRecorder();
    await page.keyboard.press('Space');
    await sleep(900);
    const frames = await page.evaluate(() => window.__bowCap ? window.__bowCap.frames : {});
    for (const [name, url] of Object.entries(frames)) {
      fs.writeFileSync(`test/e2e/shots/bow-${TAG}-${label}-${name}.png`, Buffer.from(url.split(',')[1], 'base64'));
    }
    console.log(label, 'beats captured:', Object.keys(frames).join(', '));
    await sleep(600); // let the cooldown pass before the next shot
  };
  await face('KeyD'); await shoot('east');
  await face('KeyS'); await shoot('south');
  await face('KeyW'); await shoot('north');
  console.log('page errors:', JSON.stringify(errors));
  console.log('BOW PROBE DONE', TAG);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

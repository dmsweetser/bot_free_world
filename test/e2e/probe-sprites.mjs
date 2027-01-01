// Items 1/11/12 parade (Daniel, Dec 31, 2026): backs, faces,
// elbows. Two heroes staged in the Vale: a Gardener with the
// Iron Pot in hand and Ring Mail worn (shield on the off arm),
// a Wayfarer with a Short Bow. We shoot the Gardener from the
// front and the back, the Wayfarer's back (bow slung, quiver
// over the shoulder), and a swing sequence frame by frame.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18743, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-sprites.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
const errors = [];
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  async function hero(name, cls) {
    const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
    });
    await page.goto(BASE + '/');
    await page.fill('#nm', name);
    await page.click(`.clscard[data-cls="${cls}"]`);
    await page.click('#reg');
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    if (await page.isVisible('#start')) await page.click('#startGo');
    await sleep(400);
    return { ctx, page };
  }
  const A = await hero('Parade Gardener', 'gardener');
  const B = await hero('Parade Watcher', 'wayfarer');
  // Stage gear + positions, then re-enter both.
  const db = new Database(DB);
  const a = db.prepare('SELECT id FROM players WHERE name = ?').get('Parade Gardener');
  const b = db.prepare('SELECT id FROM players WHERE name = ?').get('Parade Watcher');
  const addGear = db.prepare('INSERT INTO gear_items (def, owner_id, town_id) VALUES (?, ?, NULL)');
  const pot = addGear.run('the-iron-pot', a.id).lastInsertRowid;
  const mail = addGear.run('ring-mail', a.id).lastInsertRowid;
  const bow = addGear.run('short-bow', b.id).lastInsertRowid;
  db.prepare('UPDATE players SET weapon_item = ?, armor_item = ?, last_x = ?, last_y = ? WHERE id = ?').run(pot, mail, 60.5, 61.5, a.id);
  db.prepare('UPDATE players SET weapon_item = ?, last_x = ?, last_y = ? WHERE id = ?').run(bow, 60.5, 64.5, b.id);
  db.prepare("INSERT INTO inventory (player_id, item, qty) VALUES (?, 'arrow', 10)").run(b.id);
  db.close();
  async function reenter(H) {
    await H.page.reload();
    const bridged = await H.page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) {
      await H.page.click('#ent', { timeout: 5000 }).catch(() => {});
      await H.page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    }
    if (await H.page.isVisible('#start')) await H.page.click('#startGo');
    await sleep(500);
  }
  await reenter(A); await reenter(B);
  const face = async (page, key) => { await page.keyboard.down(key); await sleep(240); await page.keyboard.up(key); await sleep(120); };
  // A faces north (his back to B's camera): Pot at the hip, shield on the arm.
  await face(A.page, 'KeyW');
  await B.page.screenshot({ path: 'test/e2e/shots/parade-gardener-back.png' });
  // A faces south (front): the resting comical face.
  await face(A.page, 'KeyS');
  await B.page.screenshot({ path: 'test/e2e/shots/parade-gardener-front.png' });
  // A faces west and east (the sides).
  await face(A.page, 'KeyA');
  await B.page.screenshot({ path: 'test/e2e/shots/parade-gardener-west.png' });
  await face(A.page, 'KeyD');
  await B.page.screenshot({ path: 'test/e2e/shots/parade-gardener-east.png' });
  // B (the bowman) turns his back: bow slung diagonal, quiver over the shoulder.
  await face(B.page, 'KeyW');
  await A.page.screenshot({ path: 'test/e2e/shots/parade-wayfarer-back.png' });
  // The swing, frame by frame, on A's own screen: wind-up, strike, recover.
  await face(A.page, 'KeyD');
  await A.page.mouse.click(450, 350); // canvas focus first — Space on a button is a click, not a swing
  await A.page.keyboard.press('Space');
  await sleep(45);
  await A.page.screenshot({ path: 'test/e2e/shots/parade-swing-1.png' });
  await sleep(70);
  await A.page.screenshot({ path: 'test/e2e/shots/parade-swing-2.png' });
  await sleep(90);
  await A.page.screenshot({ path: 'test/e2e/shots/parade-swing-3.png' });
  console.log('page errors:', JSON.stringify(errors));
  console.log('PARADE DONE');
} finally {
  if (browser) await browser.close();
  srv.kill();
}

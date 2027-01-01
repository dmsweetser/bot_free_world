// Item 23 probe (Daniel, Jan 1, 2027): flowers can't be planted —
// a free square of his own garden offers only "Look". Reproduce
// exactly: a hero holding FLOWER SEEDS (and, in a second pass,
// ONLY flower seeds) standing on a free square of his own plot —
// world-view prompt first, then the full-screen garden sheet.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18751, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-flowers.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const spawnSrv = () => spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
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
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Flower Gardener');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);
  // Stage: own plot 0, standing on a free square of it, holding seeds.
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Flower Gardener'").get();
  const plot = db.prepare('SELECT * FROM plots ORDER BY plot_id LIMIT 1').get();
  console.log('plot', JSON.stringify(plot));
  db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
  const setInv = (item, qty) => db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?) ON CONFLICT(player_id, item) DO UPDATE SET qty = excluded.qty').run(me.id, item, qty);
  setInv('flowers', 3); setInv('garden', 0); setInv('sapling', 0);
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 2.5, plot.y + 1.5, me.id);
  db.close();
  // Restart the server so the disconnect-save of the first session
  // cannot overwrite the staged spot, then enter by passkey.
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  async function reenter() {
    await page.reload();
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
    if (await page.isVisible('#start')) await page.click('#startGo');
    await sleep(600);
  }
  await reenter();
  const prompt = async () => {
    const t = await page.textContent('#promptTxt').catch(() => '(no prompt)');
    const b = await page.textContent('#btnAct').catch(() => '(no btn)');
    const vis = await page.evaluate(() => document.getElementById('prompt').style.display);
    return { prompt: t, button: b, display: vis };
  };
  console.log('WORLD hand on default sapling, pouch holds ONLY flowers:', JSON.stringify(await prompt()));
  await page.mouse.click(450, 350);
  await page.keyboard.press('Digit3'); // choose Flowers explicitly, as a player does
  await sleep(500);
  console.log('WORLD seed=flowers:', JSON.stringify(await prompt()));
  await page.screenshot({ path: 'test/e2e/shots/flowers-world-prompt.png' });
  // Press Use with flowers chosen: does it plant?
  await page.keyboard.press('KeyE');
  await sleep(700);
  const db2 = new Database(DB, { readonly: true });
  console.log('PLANTINGS after world Use (flowers chosen):', JSON.stringify(db2.prepare('SELECT type, x, y FROM plantings').all()));
  console.log('INV after:', JSON.stringify(db2.prepare('SELECT item, qty FROM inventory WHERE player_id = ?').all(me.id)));
  db2.close();
  // The full-screen garden sheet: open the panel, Tend the garden.
  await page.click('#panelBtn');
  await sleep(300);
  await page.click('#gardenBtn');
  await sleep(600);
  console.log('GARDEN display:', await page.evaluate(() => document.getElementById('garden').style.display));
  // Tap a free square (the first cell).
  await page.click('#gGrid .gsq >> nth=0');
  await sleep(400);
  const sheet = await page.evaluate(() => {
    const gs = document.getElementById('gSeeds');
    return {
      gSeedsDisplay: gs.style.display,
      buttons: [...gs.querySelectorAll('button')].map((b) => ({ s: b.dataset.s, text: b.textContent, disabled: b.disabled })),
      msg: document.getElementById('gMsg').textContent,
    };
  });
  console.log('SHEET after tapping free square 0:', JSON.stringify(sheet));
  await page.screenshot({ path: 'test/e2e/shots/flowers-garden-sheet.png' });
  console.log('page errors:', JSON.stringify(errors));
  console.log('FLOWERS PROBE DONE');
} finally {
  if (browser) await browser.close();
  srv.kill();
}

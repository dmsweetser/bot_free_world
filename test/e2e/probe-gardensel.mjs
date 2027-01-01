// Item 39 frames (Daniel, Jan 1, 2027): the selected garden
// square, before/after, at desktop and phone sizes. Stages a plot
// with a mix of squares (grown row, sprout, flowers, open earth),
// opens the garden view, selects the grown row, and shoots the
// sheet. Usage: node probe-gardensel.mjs <tag>
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const TAG = process.argv[2] || 'x';
const PORT = 18781, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-gsel.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const spawnSrv = () => spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
let srv = spawnSrv();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  for (const [name, vp] of [['desktop', { width: 900, height: 700 }], ['phone', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
    });
    await page.goto(BASE + '/');
    await page.fill('#nm', 'Sel Gardener ' + name);
    await page.click('.clscard[data-cls="gardener"]');
    await page.click('#reg');
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    if (await page.isVisible('#start')) await page.click('#startGo');
    await sleep(400);
    const db = new Database(DB);
    const me = db.prepare("SELECT id FROM players WHERE name = ?").get('Sel Gardener ' + name);
    const plot = db.prepare('SELECT * FROM plots WHERE plot_id NOT IN (SELECT plot_id FROM homesteads) ORDER BY plot_id LIMIT 1').get();
    db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
    const now = Date.now();
    const plant = (i, type, ageMs, watered) => {
      const x = plot.x + (i % 5), y = plot.y + Math.floor(i / 5);
      db.prepare('INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, 0, ?, ?, ?)')
        .run(plot.plot_id, x, y, type, now - ageMs, now, me.id, now, watered ? now + 86400000 : now - 1000, now - ageMs);
    };
    plant(2, 'garden', 400 * 86400000, true);   // a grown berry row
    plant(7, 'sapling', 1000, true);            // a sprout
    plant(8, 'flowers', 400 * 86400000, false); // grown flowers, dry
    db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 2.5, plot.y + 1.5, me.id);
    db.close();
    srv.kill(); await sleep(600); srv = spawnSrv();
    for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
    await page.reload();
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
    await sleep(500);
    await page.keyboard.press('e'); // Use on the plot: the sheet opens
    await sleep(700);
    await page.evaluate(() => { document.querySelectorAll('#gGrid .gsq')[2].click(); }); // select the grown row
    await sleep(500);
    const el = await page.$('#gardenCard');
    await el.screenshot({ path: `test/e2e/shots/gardensel-${TAG}-${name}.png` });
    console.log(name, 'shot taken');
    await ctx.close();
  }
  console.log('GARDENSEL DONE', TAG);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

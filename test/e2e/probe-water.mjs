// Item 43 probe (Daniel, Jan 1, 2027): watering must be READABLE.
// Stages one plot with four plantings at four drink depths — a
// deep drink (23h left), a thinning drink (3h), a middling drink
// (13h), and a dry square — then reads the garden sheet the way a
// player would: the tags must name the depth, the deep square's
// water button must say it holds a full drink, the whole-garden
// button must count only the squares that would actually drink,
// and the world view must show damp earth under the watered rows.
// Run with BFW_TAG=after for assertions; BFW_TAG=before (against a
// pre-item-43 checkout) only takes the frames.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { createRequire } = await import('node:module');
const require2 = createRequire(process.env.HOME + '/workspace/survival-game/tests/node_modules/noop.js');
const { chromium } = require2('playwright-core');
const Database = require2(process.env.HOME + '/workspace/bot_free_world/node_modules/better-sqlite3');
const REPO = process.env.BFW_REPO || process.env.HOME + '/workspace/bot_free_world';
const TAG = process.env.BFW_TAG || 'after';
const PORT = 3427;
const BASE = 'http://localhost:' + PORT;
const DB = '/tmp/bfw-water-' + TAG + '.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch {} }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (c, l) => { console.log((c ? 'PASS' : 'FAIL') + '  ' + l); if (!c && TAG === 'after') failures++; };
function spawnSrv() {
  return spawn('node', ['server.js'], { cwd: REPO, env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' }, stdio: ['ignore', 'pipe', 'pipe'] });
}
let srv = spawnSrv();
for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.HOME + '/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--use-gl=swiftshader'] });
  for (const [name, vp] of [['desktop', { width: 1100, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });
    await page.goto(BASE + '/');
    await page.fill('#nm', 'Water Reader ' + name);
    await page.click('.clscard[data-cls="gardener"]');
    await page.click('#reg');
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    if (await page.isVisible('#start')) await page.click('#startGo');
    await sleep(400);
    const db = new Database(DB);
    const me = db.prepare('SELECT id FROM players WHERE name = ?').get('Water Reader ' + name);
    const plot = db.prepare('SELECT * FROM plots WHERE plot_id NOT IN (SELECT plot_id FROM homesteads) ORDER BY plot_id LIMIT 1').get();
    db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
    const now = Date.now();
    const plant = (i, type, ageMs, wleftMs) => {
      const x = plot.x + (i % 5), y = plot.y + Math.floor(i / 5);
      db.prepare('INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1, 0, ?, ?, ?)')
        .run(plot.plot_id, x, y, type, now - ageMs, now, me.id, now, now + wleftMs, now - ageMs);
    };
    plant(2, 'garden', 400 * 86400000, 24 * 3600000 - 120000);  // a row watered two minutes ago: a full drink
    plant(3, 'garden', 400 * 86400000, 3 * 3600000);   // grown row, drink nearly spent
    plant(7, 'flowers', 400 * 86400000, -1000);        // grown flowers, dry
    plant(8, 'sapling', 1000, 13 * 3600000);           // sprout, has drink
    // Stand on an EMPTY square of the plot (square 15): Use there
    // opens the garden sheet (item 27). On a planted square the
    // same key would water or tend instead — as it should.
    db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 0.5, plot.y + 3.5, me.id);
    db.close();
    srv.kill(); await sleep(600); srv = spawnSrv();
    for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
    await page.reload();
    const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
    if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
    await sleep(600);
    // The world first: damp earth under the watered rows, dust under the dry.
    await page.screenshot({ path: `test/e2e/shots/water-${TAG}-${name}-world.png` });
    await page.keyboard.press('e');
    await sleep(700);
    const tags = await page.evaluate(() => [...document.querySelectorAll('#gGrid .gsq small')].map((s) => s.textContent));
    console.log(name, 'tags:', JSON.stringify(tags.filter(Boolean)));
    ok(tags.some((t) => t.includes('deep drink')), name + ': the deep square says "deep drink"');
    ok(tags.some((t) => t.includes('drink nearly spent')), name + ': the thinning square says "drink nearly spent"');
    ok(tags.some((t) => t.includes('dry — waiting')), name + ': the dry square says "dry — waiting"');
    ok(tags.some((t) => t.includes('has drink')), name + ': the middling square says "has drink"');
    await page.evaluate(() => { document.querySelectorAll('#gGrid .gsq')[2].click(); });
    await sleep(400);
    const wone = await page.evaluate(() => document.getElementById('gWaterOne').textContent);
    const wall = await page.evaluate(() => document.getElementById('gWaterAll').textContent);
    const msg = await page.evaluate(() => document.getElementById('gMsg').textContent);
    ok(/full drink/.test(wone), name + ': deep square water button says so — "' + wone + '"');
    ok(/2 squares will drink/.test(wall), name + ': whole-garden button counts the thirsty — "' + wall + '"');
    ok(/about a day of growing left/.test(msg), name + ': the square message gives the depth — "' + msg + '"');
    const el = await page.$('#gardenCard');
    await el.screenshot({ path: `test/e2e/shots/water-${TAG}-${name}.png` });
    // And the dry square: its water button is the plain invitation again.
    await page.evaluate(() => { document.querySelectorAll('#gGrid .gsq')[7].click(); });
    await sleep(400);
    const woneDry = await page.evaluate(() => document.getElementById('gWaterOne').textContent);
    ok(woneDry === 'Water this square deeply', name + ': dry square water button is the plain call — "' + woneDry + '"');
    ok(errs.length === 0, name + ': no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
    await ctx.close();
  }
  console.log('WATER DONE', TAG, failures ? failures + ' FAILURES' : 'all checks passed');
} finally {
  if (browser) await browser.close();
  if (srv) srv.kill();
}
process.exit(TAG === 'after' && failures ? 1 : 0);

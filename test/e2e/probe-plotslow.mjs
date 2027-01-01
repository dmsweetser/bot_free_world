// Item 34 probe (Daniel, Jan 1, 2027): with the plot round-trip
// artificially slowed, a double-tap on Plant spins the control
// and the square, sends exactly ONE deed, and plants exactly
// once. The wrapper delays outgoing 'gplant' messages by 1.2s so
// the in-flight state can be observed and double-tapped.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18775, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-plotslow.db';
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
  const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } });
  await ctx.addInitScript(() => {
    const RealWS = window.WebSocket;
    window.__gplantSends = 0;
    window.WebSocket = class extends RealWS {
      send(data) {
        if (typeof data === 'string' && data.includes('"gplant"')) {
          window.__gplantSends++;
          const self = this;
          setTimeout(() => super.send(data), 1200); // the slow road to the Vale
          return;
        }
        return super.send(data);
      }
    };
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Slow Gardener');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Slow Gardener'").get();
  const plot = db.prepare('SELECT * FROM plots ORDER BY plot_id LIMIT 1').get();
  db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
  db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?) ON CONFLICT(player_id, item) DO UPDATE SET qty = excluded.qty').run(me.id, 'berries', 2);
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 2.5, plot.y + 1.5, me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(600);
  await page.keyboard.press('e'); // Use: the garden view opens on the square
  await sleep(600);
  // Double-tap the berries chooser while the road is slow.
  await page.evaluate(() => {
    const b = document.querySelector('#gSeeds [data-s="berries"]');
    b.click(); b.click();
  });
  await sleep(450); // mid-flight: the deed is still on the road
  const mid = await page.evaluate(() => ({
    sends: window.__gplantSends,
    btnDisabled: document.querySelector('#gSeeds [data-s="berries"]').disabled,
    btnSpinning: document.querySelector('#gSeeds [data-s="berries"]').classList.contains('spinning'),
    cellSpinning: document.querySelectorAll('#gGrid .gsq')[7].classList.contains('spinning'),
    waterDisabled: document.getElementById('gWaterAll').disabled,
  }));
  ok(mid.sends === 1, 'the double-tap sent exactly ONE plant deed (sends: ' + mid.sends + ')');
  ok(mid.btnDisabled && mid.btnSpinning, 'the Plant control spins and refuses taps mid-flight');
  ok(mid.cellSpinning, 'the square it acts on spins too');
  ok(mid.waterDisabled, 'the other deed controls refuse taps while one deed flies');
  await page.screenshot({ path: '/tmp/bfw-plotslow.png' });
  await sleep(2200); // the deed lands, the view re-renders
  const db2 = new Database(DB, { readonly: true });
  const plantings = db2.prepare('SELECT COUNT(*) AS n FROM plantings WHERE plot_id = ?').get(plot.plot_id).n;
  const berries = db2.prepare("SELECT qty FROM inventory WHERE player_id = ? AND item = 'berries'").get(me.id).qty;
  db2.close();
  ok(plantings === 1, 'exactly one planting stands after the double-tap (found: ' + plantings + ')');
  ok(berries === 1, 'exactly one berry was spent (left: ' + berries + ')');
  const settled = await page.evaluate(() => ({
    spinning: !!document.querySelector('#gSeeds [data-s="berries"]') && document.querySelector('#gSeeds [data-s="berries"]').classList.contains('spinning'),
    cellSpinning: document.querySelectorAll('#gGrid .gsq')[7].classList.contains('spinning'),
  }));
  ok(!settled.spinning && !settled.cellSpinning, 'when the answer lands, the spinning stops');
  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join(' | ') : 'no page errors');
} catch (e) {
  console.log('PROBE ERROR', e.message);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

// Items 27/30/31/32 probe (Daniel, Jan 1, 2027): the garden lets
// him PICK (nothing auto-plants), plantings are named, a square can
// be cleared (seed lost, two taps), place-actions are out of the
// pack, bushes give berries, and the tips panel is gone — teaching
// is a one-time pulse in the moment, remembered on the device.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18763, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-batch.db';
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
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Batch Gardener');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);

  // Stage: own plot, berries + a flower seed in the pouch, standing
  // on square (2,1) of the plot.
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Batch Gardener'").get();
  const plot = db.prepare('SELECT * FROM plots ORDER BY plot_id LIMIT 1').get();
  db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot.plot_id, me.id, '', Date.now());
  const setInv = (item, qty) => db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?) ON CONFLICT(player_id, item) DO UPDATE SET qty = excluded.qty').run(me.id, item, qty);
  setInv('berries', 2); setInv('flowers', 1); setInv('garden', 0); setInv('sapling', 0);
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(plot.x + 2.5, plot.y + 1.5, me.id);
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(600);

  // Item 32: the tips panel is gone; item 30: the drawer squatters too.
  ok(await page.evaluate(() => !document.getElementById('obj')), 'item 32: no tips panel in the DOM');
  ok(await page.evaluate(() => !document.getElementById('waterAllBtn') && !document.getElementById('boardBtn')
    && !document.getElementById('releaseBtn') && !document.getElementById('gardenBtn') && !document.getElementById('hbtn')
    && !document.getElementById('seeds')), 'item 30: no place-actions left in the pack drawer');
  ok(await page.evaluate(() => !!document.getElementById('gWaterAll')), 'item 30: water-all lives in the garden view');

  // Item 27: Use on the free square opens the sheet, focused, and
  // plants NOTHING until the pick.
  await page.keyboard.press('e');
  await page.waitForSelector('#garden:not([hidden])', { timeout: 5000 }).catch(() => {});
  const gardenShown = await page.evaluate(() => { const g = document.getElementById('garden'); return g && g.style.display !== 'none' && !g.hidden; });
  ok(gardenShown, 'item 27: Use on a free own square opens the garden view');
  const info0 = await page.textContent('#gMsg');
  ok(/open earth/.test(info0), 'item 27: the focused square reads as open earth (nothing auto-planted): ' + info0.trim());
  const berryBtn = await page.textContent('#gSeeds [data-s="berries"]');
  ok(/blueberry bush \(from a berry\) · you hold 2/i.test(berryBtn), 'item 31+54: the chooser lists berries with their count: ' + berryBtn.trim());
  const hints1 = await page.evaluate(() => localStorage.getItem('bfw-hints') || '');
  ok(/plant/.test(hints1), 'item 32: the plant hint is remembered on the device');

  // Pick the berry: a berry row plants, named in the sheet.
  await page.click('#gSeeds [data-s="berries"]');
  await sleep(700);
  const info1 = await page.textContent('#gMsg');
  ok(/Blueberry bush/.test(info1), 'item 27+31: the planted square is NAMED: ' + info1.trim());
  // Select another free square so the chooser shows, as a player
  // would see it, then read the count there.
  await page.evaluate(() => { document.querySelectorAll('#gGrid .gsq')[0].click(); });
  await sleep(300);
  const berryBtn2 = await page.textContent('#gSeeds [data-s="berries"]');
  ok(/you hold 1/.test(berryBtn2), 'item 31: planting spent exactly one berry: ' + berryBtn2.trim());
  await page.evaluate(() => { document.querySelectorAll('#gGrid .gsq')[7].click(); });
  await sleep(300);
  await page.screenshot({ path: '/tmp/bfw-batch-garden.png' });

  // Item 27(c): Clear — two taps, the seed lost, the face says so.
  const clearLabel = await page.textContent('#gClear');
  ok(/seed is lost/.test(clearLabel), 'item 27: the Clear button states its consequence: ' + clearLabel.trim());
  await page.click('#gClear');
  await sleep(200);
  const armed = await page.textContent('#gClear');
  ok(/tap again/.test(armed), 'item 27: the first tap arms, it does not clear: ' + armed.trim());
  const infoMid = await page.textContent('#gMsg');
  ok(/Blueberry bush/.test(infoMid), 'item 27: still planted after one tap');
  await page.click('#gClear');
  await sleep(700);
  const info2 = await page.textContent('#gMsg');
  ok(/open earth/.test(info2), 'item 27: the second tap clears the square: ' + info2.trim());
  const berryBtn3 = await page.textContent('#gSeeds [data-s="berries"]');
  ok(/you hold 1/.test(berryBtn3), 'item 27: the cleared seed is LOST, not returned: ' + berryBtn3.trim());

  // Item 30: home naming lives in the garden view now.
  ok(await page.evaluate(() => { const r = document.getElementById('gHomeRow'); return r && r.style.display !== 'none'; }),
    'item 30: home naming lives in the garden view');

  // Item 32: hints persist across a reload (device memory).
  await page.click('#gClose');
  await page.reload();
  const bridged2 = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged2) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(500);
  const hints2 = await page.evaluate(() => localStorage.getItem('bfw-hints') || '');
  ok(/plant/.test(hints2), 'item 32: shown hints survive a reload — they will not fire again');

  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join(' | ') : 'no page errors');
} catch (e) {
  console.log('PROBE ERROR', e.message);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

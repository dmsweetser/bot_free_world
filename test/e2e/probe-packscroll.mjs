// Item 36 probe (Daniel, Jan 1, 2027): the pack runs past its
// bounds with no way to reach what's below. Stage a deliberately
// over-full pack on a phone-sized screen, open the drawer, and
// try wheel and touch-drag: can the last row be reached?
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18779, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-pack.db';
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
  await page.fill('#nm', 'Full Pack');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(400);
  // Over-fill the pack: every stack kind, every seed, and a dozen gear pieces.
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Full Pack'").get();
  const setInv = (item, qty) => db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?) ON CONFLICT(player_id, item) DO UPDATE SET qty = excluded.qty').run(me.id, item, qty);
  for (const [it, q] of [['berries', 14], ['blooms', 6], ['herbs', 5], ['honeycomb', 4], ['arrow', 40], ['sapling', 9], ['garden', 8], ['flowers', 7]]) setInv(it, q);
  for (const def of ['coppice-bill', 'thornweave-shawl', 'oak-bow', 'reed-sling', 'iron-cap', 'wool-cloak', 'stone-axe', 'leather-jerkin']) {
    db.prepare('INSERT INTO gear_items (def, owner_id, town_id) VALUES (?, ?, NULL)').run(def, me.id);
  }
  db.close();
  srv.kill(); await sleep(600); srv = spawnSrv();
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) { await page.click('#ent', { timeout: 5000 }).catch(() => {}); await page.waitForSelector('#game:not([hidden])', { timeout: 20000 }); }
  await sleep(600);
  await page.click('#panelBtn');
  await sleep(500);
  const dims = await page.evaluate(() => {
    const d = document.getElementById('drawer'), s = document.getElementById('drawerScroll');
    return { scrollH: s.scrollHeight, clientH: s.clientHeight, open: d.classList.contains('open'),
      regionTouch: getComputedStyle(s).touchAction, regionOverflow: getComputedStyle(s).overflowY };
  });
  console.log('scroll-region dims:', JSON.stringify(dims));
  ok(dims.scrollH > dims.clientH, 'the staged pack overflows its scroll region (scrollH ' + dims.scrollH + ' > clientH ' + dims.clientH + ')');
  ok(dims.regionOverflow === 'auto' && dims.regionTouch === 'pan-y', 'the region is a true scroll region (overflow auto, touch pan-y)');
  const headBefore = await page.evaluate(() => { const r = document.getElementById('meLine').getBoundingClientRect(); return { top: r.top, left: r.left }; });
  // Wheel over the region.
  const box = await page.evaluate(() => { const r = document.getElementById('drawerScroll').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(box.x, box.y);
  await page.mouse.wheel(0, 600);
  await sleep(300);
  const afterWheel = await page.evaluate(() => document.getElementById('drawerScroll').scrollTop);
  ok(afterWheel > 0, 'the wheel scrolls the pack (scrollTop: ' + afterWheel + ')');
  const headAfter = await page.evaluate(() => { const r = document.getElementById('meLine').getBoundingClientRect(); return { top: r.top, left: r.left }; });
  ok(headBefore.top === headAfter.top && headBefore.left === headAfter.left, 'the facts header stands steady while the pack scrolls beneath it');
  // Touch-drag upward on the region.
  await page.evaluate(() => { document.getElementById('drawerScroll').scrollTop = 0; });
  const cdp2 = await ctx.newCDPSession(page);
  await cdp2.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: 600, id: 1 }] });
  for (let i = 1; i <= 6; i++) await cdp2.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x, y: 600 - i * 60, id: 1 }] });
  await cdp2.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(400);
  const afterDrag = await page.evaluate(() => document.getElementById('drawerScroll').scrollTop);
  ok(afterDrag > 0, 'a touch-drag scrolls the pack (scrollTop: ' + afterDrag + ')');
  // The last row reachable?
  await sleep(250);
  const reach = await page.evaluate(() => {
    const d = document.getElementById('drawerScroll');
    d.scrollTop = d.scrollHeight;
    // The last MEANINGFUL row of the whole region (pack, town line,
    // standing) — the true bottom of what a player scrolls for.
    const all = [...d.querySelectorAll('#invBox > *, #lb > *')].filter((el) => el.getBoundingClientRect().height > 0);
    const last = all[all.length - 1];
    const r = last.getBoundingClientRect(), dr = d.getBoundingClientRect();
    return { rows: all.length, lastVisible: r.bottom <= dr.bottom + 2 && r.top >= dr.top - 2, lastText: last.textContent.slice(0, 40), rb: Math.round(r.bottom), drb: Math.round(dr.bottom) };
  });
  console.log('reach:', JSON.stringify(reach));
  ok(reach.lastVisible, 'the last pack row can be brought into view — nothing is unreachable');
  await page.screenshot({ path: '/tmp/bfw-packscroll.png' });

  // Item 37: a tap on the world closes the panel, and the tap is
  // spent — the hero does not walk toward it.
  const posOf = () => { const d = new Database(DB, { readonly: true }); const r = d.prepare('SELECT last_x, last_y FROM players WHERE id = ?').get(me.id); d.close(); return r; };
  const before = posOf();
  await page.mouse.click(60, 500); // far from the drawer: the world beneath
  await sleep(400);
  const closedNow = await page.evaluate(() => !document.getElementById('drawer').classList.contains('open'));
  ok(closedNow, 'item 37: a tap away closes the panel');
  await sleep(1500);
  const after = posOf();
  ok(Math.abs(after.last_x - before.last_x) < 0.01 && Math.abs(after.last_y - before.last_y) < 0.01,
    'item 37: the closing tap did not act on the world (hero unmoved)');
  // And the explicit ways still work.
  await page.click('#panelBtn'); await sleep(400);
  ok(await page.evaluate(() => document.getElementById('drawer').classList.contains('open')), 'item 37: the panel button still opens it');
  await page.click('#drawerX'); await sleep(400);
  ok(await page.evaluate(() => !document.getElementById('drawer').classList.contains('open')), 'item 37: the ✕ still closes it');
  console.log(errors.length ? 'PAGE ERRORS: ' + errors.join(' | ') : 'no page errors');
} catch (e) {
  console.log('PROBE ERROR', e.message);
} finally {
  if (browser) await browser.close();
  srv.kill();
}

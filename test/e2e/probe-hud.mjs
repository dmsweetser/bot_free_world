// Items 59 + amendment (Daniel, Jan 1, 2027): the top-left
// collapses to a slim health bar and a ⋯ button; the tap opens
// standing AND pack together in that same home — info above,
// pack below, the pack keeping its own scroll under the steady
// header (item 36) and its tap-away-to-close (item 37). The
// right side of the screen belongs to the world again.
// Frames: hud-{rest,open}-{phone,desktop}.png
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const TAG = process.argv[3] || 'now';
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18783, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-hud.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (cond, label) => console.log((cond ? 'PASS' : 'FAIL') + '  ' + label);
let browser;
const errors = [];
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });

  async function hero(viewport, name, shotTag) {
    const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 500, isMobile: viewport.width < 500 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push('page: ' + e.message));
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
    });
    await page.goto(BASE + '/');
    await page.fill('#nm', name);
    await page.click('.clscard[data-cls="gardener"]');
    await page.click('#reg');
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    if (await page.isVisible('#start')) await page.click('#startGo');
    await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
    await sleep(500);
    return { ctx, page };
  }

  // ---- phone: resting state is slim; the old sprawl is gone ----
  const P = await hero({ width: 390, height: 844 }, 'Hud Phone', 'phone');
  const rest = await P.page.evaluate(() => {
    const hud = document.getElementById('hud').getBoundingClientRect();
    return {
      hudH: hud.height, hudW: hud.width,
      statsVisible: !!document.querySelector('#hudStats') && document.getElementById('hudPanel').classList.contains('open'),
      statsTextShown: (() => { const el = document.getElementById('hudStats'); const r = el.getBoundingClientRect(); return r.height > 0 && getComputedStyle(document.getElementById('hudPanel')).display !== 'none'; })(),
      panelBtn: !!document.getElementById('panelBtn'), drawer: !!document.getElementById('drawer'),
      btn: document.getElementById('hudBtn').textContent,
    };
  });
  ok(rest.hudH <= 40, `resting HUD is a slim bar (${rest.hudH}px tall)`);
  ok(!rest.statsTextShown, 'the standing sprawl is NOT on screen at rest');
  ok(!rest.panelBtn && !rest.drawer, 'the old right-side pack button and drawer are gone');
  ok(rest.btn.includes('⋯'), 'the ⋯ button rides beside the hearts');
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-rest-phone.png' });

  // Over-fill the pack so the scroll region has something to prove.
  const db = new Database(DB);
  const me = db.prepare("SELECT id FROM players WHERE name = 'Hud Phone'").get();
  const setInv = (item, qty) => db.prepare('INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?) ON CONFLICT(player_id, item) DO UPDATE SET qty = excluded.qty').run(me.id, item, qty);
  for (const [it, q] of [['berries', 14], ['blooms', 6], ['herbs', 5], ['honeycomb', 4], ['arrow', 40], ['sapling', 9], ['garden', 8], ['flowers', 7]]) setInv(it, q);
  for (const def of ['coppice-bill', 'thornweave-shawl', 'oak-bow', 'reed-sling', 'iron-cap', 'wool-cloak', 'stone-axe', 'leather-jerkin']) {
    db.prepare('INSERT INTO gear_items (def, owner_id, town_id) VALUES (?, ?, NULL)').run(def, me.id);
  }
  db.close();
  await P.page.reload();
  await P.page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 15000 });
  if (await P.page.isVisible('#ent')) await P.page.click('#ent');
  await P.page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && document.getElementById('game').hidden === false, null, { timeout: 15000 }).catch(() => {});
  await sleep(600);

  // ---- opened: info above, pack below, pack scrolls, header steady ----
  await P.page.tap('#hudBtn');
  await P.page.waitForSelector('#hudPanel.open', { timeout: 5000 });
  await sleep(400);
  const opened = await P.page.evaluate(() => {
    const panel = document.getElementById('hudPanel');
    const stats = document.getElementById('hudStats');
    const inv = document.getElementById('invBox');
    const sc = document.getElementById('packScroll');
    const cc = document.getElementById('charCard');
    const pc = document.getElementById('packCard');
    const pr = panel.getBoundingClientRect(), sr = stats.getBoundingClientRect(), ir = inv.getBoundingClientRect();
    const cr = cc ? cc.getBoundingClientRect() : null, kr = pc ? pc.getBoundingClientRect() : null;
    return {
      statsText: stats.textContent.slice(0, 30), infoAbovePack: sr.top < ir.top && sr.top >= pr.top,
      scrollable: sc.scrollHeight > sc.clientHeight + 4,
      panelW: pr.width, panelLeft: pr.left,
      twoCards: !!(cc && pc), cardGap: cr && kr ? kr.top - cr.bottom : -1,
      cardsSeparate: !!(cr && kr && kr.top >= cr.bottom && cc.contains(stats) && pc.contains(sc) && !cc.contains(sc)),
    };
  });
  ok(opened.statsText.length > 5, 'opened panel shows the standing');
  ok(opened.infoAbovePack, 'info sits above the pack');
  ok(opened.twoCards && opened.cardsSeparate, 'item 73: character and pack are two separate panels (charCard / packCard)');
  ok(opened.cardGap >= 4, 'item 73: a real gap between the two panels (' + opened.cardGap + 'px)');
  ok(opened.scrollable, 'the pack region scrolls inside its own panel (item 36 kept)');
  ok(opened.panelLeft < 20 && opened.panelW <= 330, 'the panels live at the top-left, phone-width');
  const reached = await P.page.evaluate(() => {
    const sc = document.getElementById('packScroll');
    sc.scrollTop = sc.scrollHeight;
    const lb = document.getElementById('lb');
    const r = lb.getBoundingClientRect(), pr = document.getElementById('packCard').getBoundingClientRect();
    return r.bottom <= pr.bottom + 2 && sc.scrollTop > 0;
  });
  ok(reached, 'scrolled to the pack\u2019s last row (Standing) \u2014 nothing unreachable');
  await P.page.evaluate(() => { document.getElementById('packScroll').scrollTop = 0; });
  await sleep(250);
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-open-phone.png' });

  // ---- item actions still work inside the new home: eat a berry ----
  const ate = await P.page.evaluate(() => {
    const btns = [...document.querySelectorAll('#invBox button')];
    const eat = btns.find((b) => /eat/i.test(b.textContent) && /berr/i.test(b.closest('div')?.textContent || ''));
    if (eat) { eat.click(); return true; }
    return btns.length;
  });
  ok(ate === true, 'pack item actions (Eat) live and wired in the new home');

  // ---- tap-away closes, and the closing tap does not act ----
  const before = await P.page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
  await P.page.touchscreen.tap(360, 700);
  await sleep(400);
  const closed = await P.page.evaluate(() => !document.getElementById('hudPanel').classList.contains('open'));
  const after = await P.page.evaluate(() => ({ x: myPos.x, y: myPos.y }));
  ok(closed, 'tap-away closes the panel (item 37 kept)');
  ok(Math.abs(after.x - before.x) < 0.01 && Math.abs(after.y - before.y) < 0.01, 'the closing tap did not move the hero');
  await P.ctx.close();

  // ---- desktop frames ----
  const D = await hero({ width: 1280, height: 800 }, 'Hud Desk', 'desktop');
  await D.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-rest-desktop.png' });
  await D.page.click('#hudBtn');
  await D.page.waitForSelector('#hudPanel.open', { timeout: 5000 });
  await sleep(400);
  await D.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-open-desktop.png' });
  ok(true, 'desktop frames taken');
  await D.ctx.close();

  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
} finally {
  if (browser) await browser.close();
  srv.kill();
}
console.log('PROBE-HUD DONE');

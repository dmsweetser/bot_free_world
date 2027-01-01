// Items 59 + 73 + 76 + the Menu tab (Daniel, Jan 1, 2027): the
// top-left collapses to a slim health bar and a ⋯ button.
// Inside the ⋯ are THREE sub-tabs — Character, Pack, Menu (item
// 76's two, plus the menu made a proper third tab in place of
// the old full-screen overlay): a tab row at the top of the
// panel, ONE view at a time, switching on tap; each view keeps
// its own scroll (the pack's under its steady header, item 36;
// the manual's inside the Menu tab, under its standing actions)
// and the tap-away-to-close is kept (item 37). Close lives in
// the tab row, at hand from every tab. The right side of the
// screen belongs to the world again.
// The probe also covers throwing away (Daniel, Jan 1, 2027;
// scope settled the same day): GEAR ONLY. On the Pack tab a
// gear piece's Throw away button arms on the first tap — face
// naming the piece, and for good (an exclusive's face carries
// its weight) — and destroys the piece on the second. No good
// carries the button at all: food, acorns, seeds, blooms, and
// arrows are protected.
// Frames: hud-{rest,open,open-pack,toss-gear-armed}-{phone,desktop}.png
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
  for (const def of ['coppice-bill', 'thornweave-shawl', 'oak-bow', 'reed-sling', 'iron-cap', 'wool-cloak', 'stone-axe', 'leather-jerkin', 'thornwood-staff', 'the-iron-pot']) {
    db.prepare('INSERT INTO gear_items (def, owner_id, town_id) VALUES (?, ?, NULL)').run(def, me.id);
  }
  db.close();
  await P.page.reload();
  await P.page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 15000 });
  if (await P.page.isVisible('#ent')) await P.page.click('#ent');
  await P.page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && document.getElementById('game').hidden === false, null, { timeout: 15000 }).catch(() => {});
  await sleep(600);

  // ---- opened: the Character sub-tab shows first, alone ----
  await P.page.tap('#hudBtn');
  await P.page.waitForSelector('#hudPanel.open', { timeout: 5000 });
  await sleep(400);
  const opened = await P.page.evaluate(() => {
    const panel = document.getElementById('hudPanel');
    const stats = document.getElementById('hudStats');
    const cc = document.getElementById('charCard');
    const pc = document.getElementById('packCard');
    const tc = document.getElementById('tabChar'), tp = document.getElementById('tabPack'), tm = document.getElementById('tabMenu');
    const pr = panel.getBoundingClientRect(), sr = stats.getBoundingClientRect();
    const cr = cc.getBoundingClientRect(), kr = pc.getBoundingClientRect();
    return {
      statsText: stats.textContent.slice(0, 30),
      tabLabels: [tc.textContent.trim(), tp.textContent.trim(), tm.textContent.trim()],
      charTabOn: tc.classList.contains('on'), packTabOn: tp.classList.contains('on'),
      charShown: cr.height > 0 && getComputedStyle(cc).display !== 'none',
      packHidden: kr.height === 0 && getComputedStyle(pc).display === 'none',
      statsInChar: cc.contains(stats) && sr.top >= pr.top,
      panelW: pr.width, panelLeft: pr.left,
    };
  });
  ok(opened.tabLabels.join('/') === 'Character/Pack/Menu', 'the tab row reads Character / Pack / Menu');
  ok(opened.charTabOn && !opened.packTabOn, 'item 76: the Character tab starts active, unmistakably marked');
  ok(opened.charShown && opened.statsInChar, 'opened panel shows the standing on the Character tab');
  ok(opened.packHidden, 'item 76: the hidden Pack tab takes no room in the layout');
  ok(opened.panelLeft < 20 && opened.panelW <= 330, 'the panel lives at the top-left, phone-width');
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-open-phone.png' });

  // ---- tap Pack: the views trade places, the pack scrolls ----
  await P.page.tap('#tabPack');
  await sleep(300);
  const packed = await P.page.evaluate(() => {
    const cc = document.getElementById('charCard');
    const pc = document.getElementById('packCard');
    const sc = document.getElementById('packScroll');
    const cr = cc.getBoundingClientRect(), kr = pc.getBoundingClientRect();
    return {
      packShown: kr.height > 0 && getComputedStyle(pc).display !== 'none',
      charHidden: cr.height === 0 && getComputedStyle(cc).display === 'none',
      packTabOn: document.getElementById('tabPack').classList.contains('on'),
      charTabOn: document.getElementById('tabChar').classList.contains('on'),
      scrollable: sc.scrollHeight > sc.clientHeight + 4,
    };
  });
  ok(packed.packShown && packed.charHidden, 'item 76: tapping Pack shows the pack alone — the character view leaves the layout');
  ok(packed.packTabOn && !packed.charTabOn, 'item 76: the active mark moves to the Pack tab');
  ok(packed.scrollable, 'the pack region scrolls inside its own tab (item 36 kept)');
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
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-open-pack-phone.png' });

  // ---- item actions still work inside the Pack tab: eat a berry ----
  const ate = await P.page.evaluate(() => {
    const btns = [...document.querySelectorAll('#invBox button')];
    const eat = btns.find((b) => /eat/i.test(b.textContent) && /berr/i.test(b.closest('div')?.textContent || ''));
    if (eat) { eat.click(); return true; }
    return btns.length;
  });
  ok(ate === true, 'pack item actions (Eat) live and wired in the Pack tab');

  // ---- throw away: GEAR ONLY — goods carry no button at all ----
  const protectedState = await P.page.evaluate(() => ({
    berries: !!document.querySelector('[data-toss="berries"]'),
    arrows: !!document.querySelector('[data-toss="arrow"]'),
    acorns: !!document.querySelector('[data-toss="acorn"]'),
    blooms: !!document.querySelector('[data-toss="blooms"]'),
    seeds: !!document.querySelector('[data-toss="garden"]'),
    anyGood: [...document.querySelectorAll('[data-toss]')].some((b) => !b.dataset.toss.startsWith('gear:')),
  }));
  ok(!protectedState.anyGood && !protectedState.berries && !protectedState.arrows && !protectedState.acorns && !protectedState.blooms && !protectedState.seeds,
    'throw-away is gear only — no good in the pack carries the button (food, acorns, seeds, blooms, arrows protected)');

  // ---- a staff: first tap arms, second tap destroys ----
  const staff = await P.page.evaluate(() => {
    const g = (typeof INV !== 'undefined' && INV ? INV.gear : []).find((x) => x[1] === 0 && x[2] === 5); // Thornwood Staff
    const pot = (typeof INV !== 'undefined' && INV ? INV.gear : []).find((x) => x[1] === 0 && x[2] === 12); // The Iron Pot
    const potBtn = pot ? document.querySelector(`[data-toss="gear:${pot[0]}"]`) : null;
    return g ? { id: g[0], key: 'gear:' + g[0], potFace: potBtn ? potBtn.dataset.confirm : null } : null;
  });
  ok(!!staff, 'the Thornwood Staff rides the pack with its gear key');
  ok(staff && /your calling’s own treasure/.test(staff.potFace || ''), 'an exclusive’s confirm face carries its weight (the Iron Pot)');
  await P.page.evaluate((key) => { document.querySelector(`[data-toss="${key}"]`)?.scrollIntoView({ block: 'center' }); }, staff.key);
  await sleep(250);
  await P.page.tap(`[data-toss="${staff.key}"]`);
  await sleep(300);
  const armed = await P.page.evaluate((id) => {
    const b = document.querySelector(`[data-toss="gear:${id}"]`);
    return b ? { armed: b.classList.contains('armed'), text: b.textContent, still: (typeof INV !== 'undefined' && INV && INV.gear.some((x) => x[0] === id)) } : null;
  }, staff.id);
  ok(armed && armed.armed && /Throw away Thornwood Staff — for good\?/.test(armed.text), 'first tap arms the staff’s button — its face names the piece, and for good');
  ok(armed && armed.still === true, 'an armed tap destroys nothing yet');
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-toss-gear-armed-phone.png' });
  await P.page.tap(`[data-toss="${staff.key}"]`);
  await P.page.waitForFunction((id) => typeof INV !== 'undefined' && INV && !INV.gear.some((x) => x[0] === id), staff.id, { timeout: 5000 });
  const tossed = await P.page.evaluate((id) => ({ btnGone: !document.querySelector(`[data-toss="gear:${id}"]`) }), staff.id);
  ok(tossed.btnGone, 'second tap destroys the staff — the pack tells the truth at once');

  // ---- Close rides the tab row: it works from the Pack tab ----
  await P.page.tap('#hudX');
  await sleep(300);
  const closedFromPack = await P.page.evaluate(() => !document.getElementById('hudPanel').classList.contains('open'));
  ok(closedFromPack, 'Close ✕ in the tab row closes the panel from the Pack tab');

  // ---- reopen: the panel remembers the Pack tab; Character is one tap back ----
  await P.page.tap('#hudBtn');
  await P.page.waitForSelector('#hudPanel.open', { timeout: 5000 });
  await sleep(300);
  const remembered = await P.page.evaluate(() => document.getElementById('tabPack').classList.contains('on')
    && getComputedStyle(document.getElementById('packCard')).display !== 'none');
  ok(remembered, 'the panel reopens on the tab last chosen');
  await P.page.tap('#tabChar');
  await sleep(300);
  const backAgain = await P.page.evaluate(() => document.getElementById('tabChar').classList.contains('on')
    && getComputedStyle(document.getElementById('charCard')).display !== 'none'
    && getComputedStyle(document.getElementById('packCard')).display === 'none');
  ok(backAgain, 'tapping Character brings the character view back, alone');

  // ---- the Menu tab: actions at hand, the manual below ----
  await P.page.tap('#tabMenu');
  await sleep(300);
  const menuState = await P.page.evaluate(() => {
    const mc = document.getElementById('menuCard');
    const cc = document.getElementById('charCard');
    const pc = document.getElementById('packCard');
    const mr = mc.getBoundingClientRect();
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > mr.top && r.top < mr.bottom; };
    return {
      menuShown: mr.height > 0 && getComputedStyle(mc).display !== 'none',
      othersHidden: getComputedStyle(cc).display === 'none' && getComputedStyle(pc).display === 'none'
        && cc.getBoundingClientRect().height === 0 && pc.getBoundingClientRect().height === 0,
      tabOn: document.getElementById('tabMenu').classList.contains('on'),
      shareAtHand: vis(document.getElementById('shareBtn')),
      sndAtHand: vis(document.getElementById('sndTgl')),
      restartAtHand: vis(document.getElementById('restartBtn')),
      manualTop: document.getElementById('manualScroll').getBoundingClientRect().top,
      actionsBottom: document.getElementById('menuActions').getBoundingClientRect().bottom,
      oldOverlay: !!document.getElementById('menu'),
    };
  });
  ok(menuState.menuShown && menuState.othersHidden, 'the Menu tab shows alone — the other two views leave the layout');
  ok(menuState.tabOn, 'the active mark moves to the Menu tab');
  ok(!menuState.oldOverlay, 'the old full-screen menu overlay is gone');
  ok(menuState.shareAtHand && menuState.sndAtHand && menuState.restartAtHand, 'the menu actions stand at the top of the tab, at hand (Share, Sound, Start over)');
  ok(menuState.manualTop >= menuState.actionsBottom - 1, 'the manual begins below the actions — neither buries the other');
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-menu-phone.png' });

  // The boon appendix rides inside the manual, fetched on sight.
  await P.page.waitForFunction(() => document.getElementById('boonGuide').textContent.includes('Level'), null, { timeout: 8000 }).catch(() => {});
  const appendix = await P.page.evaluate(() => document.getElementById('boonGuide').textContent.replace(/\s+/g, ' ').slice(0, 60));
  ok(/Level \d/.test(appendix), 'the boon appendix renders inside the manual (fetched from /boons)');

  // A menu action works from the tab: the sound toggle flips.
  const sndBefore = await P.page.evaluate(() => document.getElementById('sndTgl').textContent);
  await P.page.tap('#sndTgl');
  await sleep(250);
  const sndAfter = await P.page.evaluate(() => document.getElementById('sndTgl').textContent);
  ok(sndBefore !== sndAfter, `a menu action works from the tab (sound: "${sndBefore}" → "${sndAfter}")`);
  await P.page.tap('#sndTgl'); // leave it as found
  await sleep(200);

  // The tab scrolls as one region (the actions block alone
  // measures ~695px at phone width — pinned fixed, it would
  // crush the manual to a slit), to the manual's very end.
  const scrollable = await P.page.evaluate(() => { const mc = document.getElementById('menuCard'); return mc.scrollHeight > mc.clientHeight + 4; });
  ok(scrollable, 'the Menu tab scrolls — actions at its head, the manual below');
  const endReached = await P.page.evaluate(() => {
    const mc = document.getElementById('menuCard');
    mc.scrollTop = mc.scrollHeight;
    const last = document.getElementById('manualScroll').lastElementChild.getBoundingClientRect();
    const card = mc.getBoundingClientRect();
    return mc.scrollTop > 0 && last.bottom <= card.bottom + 2 && last.bottom > card.top;
  });
  ok(endReached, 'scrolled to the manual’s end (the privacy/source links) — nothing unreachable');
  await P.page.screenshot({ path: 'test/e2e/shots/hud-' + TAG + '-menu-end-phone.png' });
  await P.page.evaluate(() => { document.getElementById('menuCard').scrollTop = 0; });
  await sleep(200);

  // ---- Close works from the Menu tab; the panel remembers it ----
  await P.page.tap('#hudX');
  await sleep(300);
  ok(await P.page.evaluate(() => !document.getElementById('hudPanel').classList.contains('open')), 'Close ✕ closes the panel from the Menu tab');
  await P.page.tap('#hudBtn');
  await P.page.waitForSelector('#hudPanel.open', { timeout: 5000 });
  await sleep(300);
  const rememberedMenu = await P.page.evaluate(() => document.getElementById('tabMenu').classList.contains('on')
    && getComputedStyle(document.getElementById('menuCard')).display !== 'none');
  ok(rememberedMenu, 'the panel reopens on the Menu tab — the memory covers all three tabs');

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

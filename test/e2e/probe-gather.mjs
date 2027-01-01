// Item 66 (Daniel, Jan 1, 2027): gathering made legible as one
// system. Frames: (1) a garden sheet with mixed squares — a
// grown blueberry bush beside a sprout beside a seed, each
// naming its stage, the harvest button stating its scope on its
// face; (2) a wild berry bush READY (fruit bright) and (3) the
// same bush RESTING after the gather (fruit gone) — readiness
// you can see before you ever stand on the thing.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18789, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe-gather.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
let srv = spawn('node', ['server.js'], {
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('page: ' + e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Gatherer');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });

  // Claim the first plot the way loop-play does: stand on it, Use.
  const plot = await page.evaluate(() => S.hs ? null : null).catch(() => null);
  await page.evaluate(() => {
    // walk target: the first plot anchor is in the world feed's plots (PL)
    const p = PL[0]; window.__plot = p;
  });
  // Use the server's own knowledge instead: teleport is not a
  // client power — walk by clicking is slow. The probe stages
  // through the DB between boots, like its siblings.
  const db0 = new Database(DB);
  const meRow = db0.prepare("SELECT id FROM players WHERE name = 'Gatherer'").get();
  db0.close();
  srv.kill(); await sleep(400);
  // Stage: claim plot of the first town for our hero directly in
  // the store's tables, with three plantings at three stages.
  const { startTestServer } = createRequire('/home/hatch/workspace/bot_free_world/test/e2e/x.js')('/home/hatch/workspace/bot_free_world/test/helper.js');
  const scratch = await startTestServer({ dbPath: '/tmp/bfw-gather-geo.db' });
  const town = scratch.handle.internals.world.towns[0];
  const plot0 = scratch.handle.internals.world.plots[0];
  // The plot's own squares, read off the terrain itself ('p'
  // tiles whose plotIdAt is this plot), first row first.
  const sq = [];
  for (let y = plot0.y - 2; y < plot0.y + 8; y++) for (let x = plot0.x - 2; x < plot0.x + 10; x++) {
    if (scratch.handle.internals.plotIdAt(x, y) === plot0.plot_id) sq.push({ x, y });
  }
  sq.sort((a, b) => a.y - b.y || a.x - b.x);
  scratch.handle.close();
  for (const f of ['/tmp/bfw-gather-geo.db', '/tmp/bfw-gather-geo.db-wal', '/tmp/bfw-gather-geo.db-shm']) { try { fs.unlinkSync(f); } catch {} }
  const db = new Database(DB);
  const now = Date.now(), DAY = 86400000;
  db.prepare('INSERT INTO homesteads (plot_id, owner_id, home_name, claimed_at) VALUES (?, ?, ?, ?)').run(plot0.plot_id ?? plot0.id ?? 1, meRow.id, '', new Date(now).toISOString());
  const pid = (db.prepare('SELECT plot_id FROM homesteads WHERE owner_id = ?').get(meRow.id) || {}).plot_id;
  const ins = db.prepare('INSERT INTO plantings (plot_id, x, y, type, planted_at, water_bonus_ms, last_watered_at, planter_id, home_town_id, growth_ms, anchor_at, water_until, last_yield_at, variety, gift_from) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, NULL)');
  // grown (fruit-blue, produce rhythm), sprout, seed — one row of the sheet
  ins.run(pid, sq[0].x, sq[0].y, 'garden', now - 400 * DAY, now, meRow.id, town.id, 400 * DAY, now - 400 * DAY, now + DAY, now - 400 * DAY, 16);
  ins.run(pid, sq[1].x, sq[1].y, 'garden', now - 2 * DAY, now, meRow.id, town.id, 20 * 3600000, now - 2 * DAY, now + DAY, now - 2 * DAY, 0);
  ins.run(pid, sq[2].x, sq[2].y, 'garden', now, 0, meRow.id, town.id, 0, now, now + 3600000, now, 29);
  // Stand on a FREE square of the plot: Use there opens the
  // garden sheet (a planted square offers its own deed instead).
  db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(sq[5].x + 0.5, sq[5].y + 0.5, meRow.id);
  db.close();
  srv = spawn('node', ['server.js'], {
    cwd: '/home/hatch/workspace/bot_free_world',
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  await page.reload();
  if (await page.isVisible('#ent')) await page.click('#ent');
  await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me && document.getElementById('game').hidden === false, null, { timeout: 15000 });
  await sleep(600);
  // Open the garden on the grown square and read the sheet.
  await page.evaluate(() => send({ t: 'act' }));
  await page.waitForSelector('#garden', { state: 'visible', timeout: 8000 }).catch(() => {});
  await sleep(700);
  const sheet = await page.evaluate(() => ({
    harvestFace: document.getElementById('gHarvest').textContent,
    squares: [...document.querySelectorAll('.gsq')].slice(0, 3).map((e) => e.textContent.replace(/\s+/g, ' ').trim().slice(0, 60)),
  }));
  console.log('sheet squares:', JSON.stringify(sheet.squares));
  ok(/Harvest this square/.test(sheet.harvestFace), `the harvest button states its scope on its face ("${sheet.harvestFace}")`);
  ok(sheet.squares.some((s) => /grown/i.test(s)) && sheet.squares.some((s) => /seed|sprout/i.test(s)), 'mixed stages name themselves in the sheet');
  await page.screenshot({ path: 'test/e2e/shots/gather-garden-mixed.png' });
  await page.evaluate(() => { document.getElementById('garden').style.display = 'none'; });

  // The wild bush, ready then resting: berries bright, then gone.
  // The feed only carries nodes near the hero, so walk outward
  // until a ready bush enters the feed, then home in on it.
  let bush = null;
  for (let i = 0; i < 30 && !bush; i++) {
    bush = await page.evaluate(() => {
      const f = (S.fg || []).find((n) => n[2] === 0 && n[3] === 1);
      if (f) return { x: f[0], y: f[1] };
      const me = S.ps.find((p) => p[0] === S.me.n);
      if (me) moveTarget = { x: me[1] + 20, y: me[2] };
      return null;
    });
    if (!bush) await sleep(2000);
  }
  ok(!!bush, 'a ready berry bush is in the feed near the hero' + (bush ? ` at ${bush.x},${bush.y}` : ''));
  if (bush) {
    await page.evaluate(({ x, y }) => { moveTarget = { x: x + 0.5, y: y + 0.5 }; }, bush);
    await page.waitForFunction(() => S.me.prompt && S.me.prompt[0] === 'forage', null, { timeout: 45000 }).catch(() => {});
    await sleep(400);
    const prompt = await page.evaluate(() => S.me.prompt && S.me.prompt[1]);
    ok(/this bush/.test(prompt || ''), `the forage prompt names its scope ("${prompt}")`);
    await page.screenshot({ path: 'test/e2e/shots/gather-bush-ready.png' });
    await page.evaluate(() => send({ t: 'act' }));
    await sleep(900);
    await page.screenshot({ path: 'test/e2e/shots/gather-bush-resting.png' });
    ok(true, 'resting frame taken after the gather');
  }
  ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.join('; ') : ''));
} finally {
  if (browser) await browser.close();
  srv.kill();
}
console.log('PROBE-GATHER DONE');

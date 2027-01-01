// Item 21 probe (Daniel, Dec 31, 2026): the pack sorts itself by
// benefit and points at the upgrade. A Gardener (light hands)
// holds a mixed bag: the Iron Pot (his own, dmg 9 at full heft),
// a Star-forged Blade (raw 10 — tempting — but heavy in his
// hands: 45% → 5), and a Warden's Broadsword (raw 8 → 4).
// With the Pot in hand: order Pot, Star-forged, Broadsword, and
// NOTHING highlighted (nothing beats the Pot). With the
// Star-forged in hand instead: the Pot rises to the top wearing
// the gold highlight and a +4 mark.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/hatch/workspace/survival-game/tests/node_modules/playwright-core');
const Database = require('/home/hatch/workspace/bot_free_world/node_modules/better-sqlite3');

const PORT = 18741, BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-probe21.db';
for (const s of ['', '-wal', '-shm']) fs.rmSync(DB + s, { force: true });
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: BASE, AUTHOR_NAME: 'Probe', PULSE_INTERVAL_MS: '600000' },
  stdio: 'ignore',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch {} await sleep(250); }
  browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.goto(BASE + '/');
  await page.fill('#nm', 'Sorting Gardener');
  await page.click('.clscard[data-cls="gardener"]');
  await page.click('#reg');
  await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(600);
  // Stage the mixed bag straight into the store, then re-enter so
  // the pack is dealt fresh.
  const db = new Database(DB);
  const hero = db.prepare('SELECT id FROM players WHERE name = ?').get('Sorting Gardener');
  const addGear = db.prepare("INSERT INTO gear_items (def, owner_id, town_id) VALUES (?, ?, NULL)");
  const pot = addGear.run('the-iron-pot', hero.id).lastInsertRowid;
  addGear.run('star-forged-blade', hero.id);
  addGear.run('wardens-broadsword', hero.id);
  db.prepare('UPDATE players SET weapon_item = ? WHERE id = ?').run(pot, hero.id);
  db.close();
  await page.reload();
  const bridged = await page.waitForSelector('#game:not([hidden])', { timeout: 6000 }).then(() => true).catch(() => false);
  if (!bridged) {
    await page.click('#ent', { timeout: 5000 }).catch(() => {});
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
  }
  if (await page.isVisible('#start')) await page.click('#startGo');
  await sleep(800);
  const scrape = () => page.evaluate(() => [...document.querySelectorAll('#invBox .crow')].map((r) => ({
    text: r.textContent.replace(/\s+/g, ' ').trim(), upg: r.classList.contains('upg'),
  })).filter((r) => /Pot|Blade|Broadsword/.test(r.text)));
  const rows1 = await scrape();
  console.log('POT IN HAND:', JSON.stringify(rows1, null, 1));
  await page.screenshot({ path: 'test/e2e/shots/probe21-pot-in-hand.png' });
  // Now put the Star-forged Blade in hand instead.
  await page.evaluate((pid) => {
    // find the blade's row button and click Take up
    const rows = [...document.querySelectorAll('#invBox .crow')];
    const blade = rows.find((r) => r.textContent.includes('Star-forged'));
    blade.querySelector('[data-eq]').click();
  });
  await sleep(900);
  const rows2 = await scrape();
  console.log('BLADE IN HAND:', JSON.stringify(rows2, null, 1));
  await page.screenshot({ path: 'test/e2e/shots/probe21-blade-in-hand.png' });
  const ok1 = rows1.length === 3 && rows1[0].text.includes('Iron Pot') && rows1[0].text.includes('in hand')
    && rows1[1].text.includes('Star-forged') && rows1[2].text.includes('Broadsword') && rows1.every((r) => !r.upg);
  const ok2 = rows2.length === 3 && rows2[0].text.includes('Iron Pot') && rows2[0].upg && rows2[0].text.includes('+4')
    && rows2[1].text.includes('Star-forged') && rows2[1].text.includes('in hand');
  console.log(ok1 && ok2 ? 'PROBE21 PASS' : 'PROBE21 FAIL');
} finally {
  if (browser) await browser.close();
  srv.kill();
}

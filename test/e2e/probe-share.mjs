// Item 49 probe: the invitation. The gate must carry share
// metadata whose image is the conk card (and no bot line
// anywhere in the share material — the amendment), the card
// must serve at 1200x630, and both share buttons must drive the
// device sheet where offered and the clipboard everywhere else.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const require2 = createRequire(path.join(process.env.HOME, 'workspace/survival-game/tests/node_modules', 'noop.js'));
const { chromium } = require2('playwright-core');
const EXE = path.join(process.env.HOME, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');

const PORT = 3428;
const BASE = `http://localhost:${PORT}`;
const DB = '/tmp/bfw-share.db';
for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }

let failures = 0;
const ok = (cond, label) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + label); if (!cond) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const srv = spawn('node', ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
srv.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

let browser;
try {
  for (let i = 0; i < 40; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch { /* not yet */ } await sleep(250); }

  const card = await fetch(BASE + '/share-card.png');
  ok(card.status === 200 && (card.headers.get('content-type') || '').includes('image/png'), 'the share card serves as a PNG');
  const bytes = Buffer.from(await card.arrayBuffer());
  ok(bytes.readUInt32BE(16) === 1200 && bytes.readUInt32BE(20) === 630, 'the card is 1200x630');

  browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(BASE + '/');
  const meta = await page.evaluate(() => {
    const get = (sel, attr) => { const el = document.querySelector(sel); return el ? el.getAttribute(attr) : null; };
    return {
      title: get('meta[property="og:title"]', 'content'),
      desc: get('meta[property="og:description"]', 'content'),
      image: get('meta[property="og:image"]', 'content'),
      tw: get('meta[name="twitter:card"]', 'content'),
    };
  });
  ok(meta.title === 'Bot-Free World — the Vale', 'og:title is the world’s name');
  ok(meta.image === 'https://botfreeworld.com/share-card.png', 'og:image points at the conk card');
  ok(meta.tw === 'summary_large_image', 'twitter card is the large image');
  ok(meta.desc && /garden/.test(meta.desc) && !/Unplayable|bot/i.test(meta.desc), 'the description invites to the place — no bot angle');
  ok(await page.evaluate(() => !!document.getElementById('shareBtn')), 'the menu carries Share the Vale');
  ok(await page.isVisible('#shareGate'), 'the gate carries the invitation');

  const shared = await page.evaluate(async () => {
    window.__shared = null;
    navigator.share = (obj) => { window.__shared = obj; return Promise.resolve(); };
    document.getElementById('shareGate').click();
    await new Promise((r) => setTimeout(r, 200));
    return window.__shared;
  });
  ok(shared && shared.url === 'https://botfreeworld.com/', 'the device sheet gets the plain front-door link');
  ok(shared && /cooking pot/.test(shared.text) && !/Unplayable|passkey|bot/i.test(shared.text), 'the share text is place and fun — no bot angle, no passkey pitch');

  const copied = await page.evaluate(async () => {
    delete navigator.share;
    window.__copied = null;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: (s) => { window.__copied = s; return Promise.resolve(); } }, configurable: true });
    const btn = document.getElementById('shareGate');
    btn.click();
    await new Promise((r) => setTimeout(r, 200));
    return { text: window.__copied, label: btn.textContent };
  });
  ok(copied.text && copied.text.endsWith('https://botfreeworld.com/'), 'the fallback copies text + link');
  ok(/Link copied/.test(copied.label), 'the button says the link was copied');
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
} finally {
  if (browser) await browser.close();
  srv.kill('SIGKILL');
}
console.log(failures ? `PROBE-SHARE: ${failures} FAILURES` : 'PROBE-SHARE: all checks pass');
process.exit(failures ? 1 : 0);

// Palette vote renderer — LOCAL ONLY, render-only.
// Boots a throwaway server per palette (temp DB, localhost), walks in
// through the real gate with a CDP virtual authenticator (exactly like
// scripts/parade.mjs), freezes the frame loop, and paints ONE lineup
// composition with the client's own draw functions. Each non-control
// palette is applied by intercepting the '/' document response and
// rewriting its colors in flight: the PAL shelf line is replaced
// wholesale with the palette's exact shelf, the four hsl() terrain
// base fills and cloakCol are re-parameterized, warm-light rgba tints
// are blended toward the palette's light, and every remaining hex
// literal is remapped through the palette's family transforms
// (relative HSL shifts, so each sprite's internal light/shade
// relationships survive). NOTHING on disk in the repo changes; the
// live site is never contacted.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const outDir = here;
fs.mkdirSync(outDir, { recursive: true });

const require2 = createRequire(path.join(process.env.HOME, 'workspace/survival-game/tests/node_modules', 'noop.js'));
const { chromium } = require2('playwright-core');
const EXE = path.join(process.env.HOME, '.cache/ms-playwright/chromium-1248/chrome-linux64/chrome');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- color helpers ----------------
function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0));
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s * 100, l * 100];
}
function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(100, s)) / 100; l = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  const to = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return '#' + to(r) + to(g) + to(b);
}

// ---------------- the four palettes ----------------
// fam transforms are RELATIVE (dh = hue shift, sM/lM = multipliers),
// except stone, which re-tints grays absolutely (hue/sat set, lM kept).
const PALETTES = [
  {
    key: 'storybook', n: 1, label: 'STORYBOOK', sub: 'the current live palette',
    control: true,
  },
  {
    key: 'emberdark', n: 2, label: 'EMBERDARK', sub: 'Diablo-ward: ember, bone, near-black iron',
    pal: "const PAL={grass:['#5c6636','#434c26','#6d7742','#333b1f'],leaf:['#232d18','#2e3a1f','#3d4c2a'],dirt:['#6e5636','#8a6c42','#59432a','#a08054'],wood:['#4a3420','#382614','#5d422a','#77603c'],stone:['#5f5a54','#6e6862','#8a847c','#4c4844'],bone:'#e6dcc4',gold:'#e8a33d',blood:'#a52a1c'};",
    bases: [
      ['hsl(${96+v*2},38%,${33.5+v*0.5}%)', 'hsl(${88+v*2},26%,${25+v*0.4}%)'],
      ['hsl(33,36%,${47+v*2}%)', 'hsl(30,30%,${37+v*1.6}%)'],
      ['hsl(110,34%,${19+v}%)', 'hsl(96,26%,${12.5+v*0.8}%)'],
      ['hsl(36,10%,${46+v*2}%)', 'hsl(32,10%,${35+v*1.6}%)'],
      ['hsl(${h},42%,40%)', 'hsl(${h},34%,31%)'],
    ],
    fam: {
      green: { dh: -8, sM: 0.62, lM: 0.78 }, deep: { dh: -6, sM: 0.60, lM: 0.82 },
      earth: { dh: -3, sM: 0.80, lM: 0.82 }, wood: { dh: 0, sM: 0.85, lM: 0.80 },
      stone: { h: 33, s: 9, lM: 0.78 }, water: { dh: -6, sM: 0.55, lM: 0.60 },
      skin: { dh: -2, sM: 0.80, lM: 0.88 }, gold: { dh: -9, sM: 0.95, lM: 0.92 },
      red: { dh: 0, sM: 0.90, lM: 0.80 }, bone: { dh: 0, sM: 0.92, lM: 0.94 },
      violet: { dh: 0, sM: 0.65, lM: 0.78 },
    },
    unseen: '#070403', warm: { g: 196, b: 120, blend: 0.6 }, shadow: '16,10,8',
  },
  {
    key: 'highvale', n: 3, label: 'HIGHVALE', sub: "Baldur's Gate-ward: moss, gold, parchment",
    pal: "const PAL={grass:['#7a8446','#5c6634','#93995c','#47511f'],leaf:['#33451f','#41552a','#556b36'],dirt:['#96754a','#b28c58','#7d5f36','#c4a26b'],wood:['#755231','#5c3f24','#8f6535','#ab8757'],stone:['#8b8d84','#9a9c92','#b5b7ac','#74766c'],bone:'#f2ead6',gold:'#e3b83c',blood:'#b23a28'};",
    bases: [
      ['hsl(${96+v*2},38%,${33.5+v*0.5}%)', 'hsl(${82+v*2},32%,${35+v*0.5}%)'],
      ['hsl(33,36%,${47+v*2}%)', 'hsl(34,38%,${49+v*2}%)'],
      ['hsl(110,34%,${19+v}%)', 'hsl(94,30%,${20+v}%)'],
      ['hsl(36,10%,${46+v*2}%)', 'hsl(38,13%,${49+v*2}%)'],
      ['hsl(${h},42%,40%)', 'hsl(${h},38%,42%)'],
    ],
    fam: {
      green: { dh: -13, sM: 0.80, lM: 1.03 }, deep: { dh: -11, sM: 0.78, lM: 1.06 },
      earth: { dh: 1, sM: 0.90, lM: 1.05 }, wood: { dh: 0, sM: 0.90, lM: 1.06 },
      stone: { h: 46, s: 9, lM: 1.07 }, water: { dh: -8, sM: 0.70, lM: 0.95 },
      skin: { dh: 0, sM: 0.92, lM: 1.03 }, gold: { dh: -4, sM: 0.95, lM: 1.00 },
      red: { dh: 0, sM: 0.90, lM: 0.95 }, bone: { dh: 0, sM: 0.95, lM: 1.00 },
      violet: { dh: 0, sM: 0.80, lM: 1.00 },
    },
    unseen: '#050604', warm: { g: 238, b: 196, blend: 0.35 }, shadow: '10,12,8',
  },
  {
    key: 'dusk', n: 4, label: 'DUSK', sub: 'blue-green shadow, lantern amber',
    pal: "const PAL={grass:['#4f7a52','#3a5c3e','#639064','#2c4630'],leaf:['#1f4636','#2a5a44','#38704f'],dirt:['#6d5a41','#87704f','#594631','#9c8663'],wood:['#503a28','#3d2b1a','#66482a','#8a6c42'],stone:['#66707a','#78838e','#9aa4ae','#525c66'],bone:'#e9e6da',gold:'#ffb63e',blood:'#c23a30'};",
    bases: [
      ['hsl(${96+v*2},38%,${33.5+v*0.5}%)', 'hsl(${116+v*2},30%,${29+v*0.5}%)'],
      ['hsl(33,36%,${47+v*2}%)', 'hsl(30,29%,${41+v*2}%)'],
      ['hsl(110,34%,${19+v}%)', 'hsl(128,30%,${15+v}%)'],
      ['hsl(36,10%,${46+v*2}%)', 'hsl(212,11%,${41+v*2}%)'],
      ['hsl(${h},42%,40%)', 'hsl(${h},40%,35%)'],
    ],
    fam: {
      green: { dh: 14, sM: 0.92, lM: 0.88 }, deep: { dh: 16, sM: 0.90, lM: 0.90 },
      earth: { dh: -4, sM: 0.85, lM: 0.85 }, wood: { dh: 0, sM: 0.90, lM: 0.85 },
      stone: { h: 212, s: 13, lM: 0.92 }, water: { dh: 6, sM: 1.00, lM: 0.85 },
      skin: { dh: -2, sM: 0.85, lM: 0.90 }, gold: { dh: 4, sM: 1.05, lM: 1.06 },
      red: { dh: 0, sM: 0.95, lM: 0.95 }, bone: { dh: 0, sM: 0.90, lM: 0.97 },
      violet: { dh: 0, sM: 0.95, lM: 0.95 },
    },
    unseen: '#030610', warm: { g: 186, b: 104, blend: 0.65 }, shadow: '6,10,24',
  },
];

function classify(h, s, l) {
  if (l <= 7) return 'unseen';
  if (s <= 14 || (l >= 70 && s <= 20)) return 'stone';       // grays + pale steel
  if (l >= 84 && s <= 50) return 'bone';                     // bone / parchment whites
  if (h >= 38 && h <= 58 && s >= 55) return 'gold';
  if ((h <= 14 || h >= 345) && s >= 35) return 'red';
  if (h >= 190 && h <= 240 && s >= 20 && l <= 72) return 'water';
  if (h >= 235 && h <= 290 && l <= 40) return 'violet';      // lore indigo, spider purple
  if (h >= 18 && h <= 45 && s >= 45 && l >= 62) return 'skin';
  if (h >= 55 && h <= 165 && s >= 12) return l < 30 ? 'deep' : 'green';
  if (h >= 15 && h <= 58 && s >= 15) return l < 34 ? 'wood' : 'earth';
  return null;
}

function transformHtml(html, P) {
  if (P.control) return html;
  let out = html;
  for (const [from, to] of P.bases) {
    if (!out.includes(from)) console.warn(`  [${P.key}] base pattern NOT FOUND: ${from}`);
    out = out.split(from).join(to);
  }
  // cool shadow veils
  out = out.split('rgba(9,11,26,').join(`rgba(${P.shadow},`);
  out = out.split('rgba(8,10,26,').join(`rgba(${P.shadow},`);
  // warm light tints: rgba(255, g, b, a) with g>b, g>=170 -> blend toward the palette's light
  out = out.replace(/rgba\(255,(\d{2,3}),(\d{2,3}),/g, (m, g, b) => {
    g = +g; b = +b;
    if (!(g >= 170 && b >= 130 && g > b)) return m;
    const ng = Math.round(g + (P.warm.g - g) * P.warm.blend);
    const nb = Math.round(b + (P.warm.b - b) * P.warm.blend);
    return `rgba(255,${ng},${nb},`;
  });
  // every hex literal through its family transform
  out = out.replace(/#[0-9a-fA-F]{6}\b/g, (hex) => {
    const [h, s, l] = hexToHsl(hex);
    const fam = classify(h, s, l);
    if (!fam) return hex;
    if (fam === 'unseen') return P.unseen;
    const t = P.fam[fam];
    if (fam === 'stone') return hslToHex(t.h, t.s, l * t.lM);
    return hslToHex(h + (t.dh || 0), s * t.sM, l * t.lM);
  });
  // the PAL shelf last, wholesale, with the palette's exact values
  out = out.replace(/const PAL=\{[^;]*\};/, P.pal);
  return out;
}

// ---------------- the composition (painted by the client's own hands) ----------------
const PAINT = () => {
  for (const id of ['hud', 'obj', 'note', 'prompt', 'mm', 'panelBtn']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
  cx.setTransform(DPR, 0, 0, DPR, 0, 0);
  // meadow backdrop with a worn dirt path
  TILE = 120;
  for (let y = 0; y < 10; y++) for (let x = 0; x < 14; x++) cx.drawImage(spr.grass[(x * 3 + y * 7) % 10], x * 120, y * 120, 120, 120);
  for (let y = 0; y < 10; y++) cx.drawImage(spr.dirt[y % 5], 6 * 120, y * 120, 120, 120);
  camX = 0; camY = 0;
  // ---- hero row: the four callings; Ring Mail on the Warden, Star-silver on the Gardener
  TILE = 138;
  const cast = [
    { cls: 'wayfarer', look: 'pathfinder', color: cloakCol(128), wd: 10, ad: 1, fv: FV[2], seed: 11 },
    { cls: 'warden', look: 'thorns', color: cloakCol(222), wd: 6, ad: 4, fv: FV[2], seed: 7 },
    { cls: 'lorekeeper', look: 'chronicler', color: cloakCol(272), wd: 5, ad: 3, fv: FV[2], seed: 5 },
    { cls: 'gardener', look: 'orchard-keeper', color: cloakCol(42), wd: 12, ad: 5, fv: FV[3], seed: 17 },
  ];
  cast.forEach((o, i) => drawFigure(215 + i * 375, 448, { scale: 1, swing: 0, ...o }));
  // ---- monster row: goblin, great wolf, the red-marked spider, Boulderback
  const M = (kind, variant, name, gx, gy, hp = 100) => drawMonster({ idx: gx * 31 + gy * 7 + kind, kind, variant, name, hp, x: gx, y: gy }, performance.now());
  M(0, 0, null, 1.35, 5.55); M(1, 0, null, 4.15, 5.55); M(2, 2, null, 6.95, 5.55); M(3, 1, 'Boulderback', 10.35, 5.55, 78);
  // ---- terrain patch: two rows of country, talls standing on the back row
  const T = 88, yB = 876, yF = 964;
  const back = [spr.grass[2], spr.grass[7], spr.grass[1], spr.dirt[1], spr.forest[1], spr.forest[3], spr.water, spr.bridge, spr.water, spr.hollow[1], spr.grass[4], spr.grass[0], spr.grass[3], spr.grass[5], spr.dirt[0], spr.grass[8], spr.grass[2]];
  back.forEach((s, i) => cx.drawImage(s, 30 + i * T, yB, T, T));
  cx.drawImage(spr.tree[0], 30 + 2 * T - 4, yB - 54, T + 8, (T + 8) * 1.5);
  cx.drawImage(spr.oak, 30 + 11 * T - 4, yB - 54, T + 8, (T + 8) * 1.5);
  cx.drawImage(spr.burrow, 30 + 13 * T - 12, yB - 34, 120, 100);
  const wt = [...waterTiles.values()][0];
  const front = [spr.plot[0], spr.plot[1], spr.plot[2], spr.dirt[2], spr.grass[6], spr.grass[9], spr.grass[1], spr.forest[0], wt || spr.water, spr.water, spr.grass[0], spr.grass[4], spr.grass[2], spr.dirt[3], spr.hollow[0], spr.grass[7], spr.grass[3]];
  front.forEach((s, i) => cx.drawImage(s, 30 + i * T, yF, T, T));
  cx.drawImage(spr.bush, 30 + 6 * T, yF - 8, T, T);
  cx.drawImage(spr.rock, 30 + 12 * T, yF - 6, T, T);
};

// ---------------- run one palette ----------------
async function runPalette(P, port) {
  const DB = `/tmp/bfw-pal-${P.key}.db`;
  for (const f of [DB, DB + '-wal', DB + '-shm']) { try { fs.unlinkSync(f); } catch { /* fresh */ } }
  const BASE = `http://localhost:${port}`;
  const server = spawn('node', ['server.js'], {
    cwd: repo,
    env: { ...process.env, PORT: String(port), RP_ID: 'localhost', ORIGIN: BASE, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
    stdio: 'ignore',
  });
  let browser;
  try {
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch { /* not yet */ }
      await sleep(250);
    }
    browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights'] });
    const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 }, deviceScaleFactor: 1, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => { errors.push(e.message); if (process.env.VERBOSE) console.log('  PAGEERROR:', e.message); });
    if (process.env.VERBOSE) {
      page.on('console', (m) => console.log('  CONSOLE:', m.type(), m.text().slice(0, 200)));
      page.on('requestfailed', (r) => console.log('  REQFAIL:', r.url(), r.failure() && r.failure().errorText));
    }
    if (!P.control) {
      await page.route('**/*', async (route) => {
        const req = route.request();
        if (req.resourceType() === 'document' && req.url() === BASE + '/') {
          const resp = await route.fetch();
          const body = await resp.text();
          await route.fulfill({ response: resp, body: transformHtml(body, P) });
        } else await route.continue();
      });
    }
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await page.goto(BASE + '/');
    await page.fill('#nm', 'Palette Voter');
    await page.click('#reg');
    await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
    await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });
    if (await page.isVisible('#start')) await page.click('#startGo');
    await sleep(400);
    await page.evaluate(() => { try { ws.close(); } catch { /* already gone */ } S = null; });
    await sleep(300);
    await page.evaluate(PAINT);
    await sleep(150);
    const file = path.join(outDir, `palette-${P.n}-${P.key}.png`);
    await page.screenshot({ path: file });
    console.log(`palette ${P.key}: wrote ${file}${errors.length ? ' (page errors: ' + errors.slice(0, 3).join(' | ') + ')' : ''}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    server.kill('SIGTERM');
  }
}

let port = 3231;
for (const P of PALETTES) {
  if (process.env.ONLY && P.key !== process.env.ONLY) { port++; continue; }
  await runPalette(P, port++);
}
console.log('all palettes rendered');

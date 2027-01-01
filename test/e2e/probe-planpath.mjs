// Probe: why did planPath refuse the road from (91,73) to the
// Wolfwood lair stand (9,138)? Reproduce the harness's own BFS in
// the page, from the stuck hero's exact tile.
import { chromium } from '/home/hatch/workspace/survival-game/tests/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 3463;
const DB = '/tmp/bfw-planpath.db';
for (const s of ['', '-wal', '-shm']) try { fs.unlinkSync(DB + s); } catch {}
const srv = spawn('node', ['server.js'], {
  cwd: '/home/hatch/workspace/bot_free_world',
  env: { ...process.env, PORT: String(PORT), RP_ID: 'localhost', ORIGIN: `http://localhost:${PORT}`, DB_PATH: DB, PULSE_INTERVAL_MS: '600000' },
  stdio: 'pipe',
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await new Promise((res) => { srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }); setTimeout(res, 6000); });
const browser = await chromium.launch({ executablePath: '/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1560, height: 1060 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
await page.goto(`http://localhost:${PORT}/`);
await page.waitForSelector('#nm', { timeout: 10000 });
await page.fill('#nm', 'Path Probe');
await page.click('.clscard[data-cls="wayfarer"]');
await page.click('#reg');
await page.waitForSelector('#game:not([hidden])', { timeout: 20000 });
if (await page.isVisible('#start')) await page.click('#startGo');
await page.waitForFunction(() => typeof S !== 'undefined' && S && S.me, null, { timeout: 10000 });

const out = await page.evaluate(() => {
  const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);
  const around = [];
  for (let y = 71; y <= 76; y++) { let row = ''; for (let x = 88; x <= 95; x++) row += grid[y * MW + x]; around.push(row); }
  const solidsNear = OBJL.filter((o) => Math.abs(o[1] - 91) <= 3 && Math.abs(o[2] - 73) <= 3).map((o) => o.join(','));
  // BFS exactly as planPath does, but reporting the reachable count
  function bfs(sx, sy, gx, gy) {
    const SOLID_OBJ = new Set(OBJL.filter((o) => o[0] !== 8 && o[0] !== 9).map((o) => o[1] + ',' + o[2]));
    const key = (x, y) => x + ',' + y;
    const prev = new Map([[key(sx, sy), null]]);
    const q = [[sx, sy]];
    while (q.length) {
      const [x, y] = q.shift();
      if (x === gx && y === gy) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, k = key(nx, ny);
        if (!prev.has(k) && nx >= 0 && ny >= 0 && nx < MW && ny < MH && !SOLID_OBJ.has(k) && FLOOR.has(grid[ny * MW + nx])) { prev.set(k, [x, y]); q.push([nx, ny]); }
      }
    }
    return { reached: prev.has(key(gx, gy)), visited: prev.size };
  }
  return {
    around, solidsNear,
    fromGreen: bfs(Math.floor(myPos.x), Math.floor(myPos.y), 9, 138),
    fromStuck: bfs(91, 73, 9, 138),
    targetChar: grid[138 * MW + 9],
    startChar: grid[73 * MW + 91],
  };
});
console.log(JSON.stringify(out, null, 1));
await browser.close();
srv.kill();
process.exit(0);

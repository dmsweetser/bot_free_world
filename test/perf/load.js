'use strict';
// Item 42 load phase (Daniel, Jan 1, 2027): try to kill the
// game with 500 players — LOCAL instance only, a child server
// on a throwaway seeded DB (test/perf/seed.js). Heroes connect
// over real sockets through the real enter ceremony, wander,
// act, swing, and answer the presence pulse with real fixture
// assertions. A canary hero only listens: the gaps between its
// state messages are the event-loop lag, honestly read.
//
// Server truth comes from /proc (the child pid): CPU and RSS
// are the server's own, never the driver's. Broadcast cost is
// counted at the sockets: messages and bytes per hero.
//
// Usage: node test/perf/load.js [--pulse 45000] [--hold 75]
//        [--stages 50,150,300,500] [--db /tmp/bfw-perf.db]
process.chdir(__dirname + '/../..');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { enterPlayer, buildAssertion } = require('../helper');
const { WebSocket } = require('ws');
const { b64uEncode, b64uDecode } = require('../../lib/b64u');

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PULSE_MS = parseInt(arg('--pulse', '45000'), 10);
const HOLD_S = parseInt(arg('--hold', '75'), 10);
const STAGES = arg('--stages', '50,150,300,500').split(',').map(Number);
const DB = arg('--db', '/tmp/bfw-perf.db');
const PORT = 3399;
const BASE = `http://localhost:${PORT}`;
const WSBASE = `ws://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const heroes = JSON.parse(fs.readFileSync('/tmp/bfw-perf-heroes.json', 'utf8')).map((h) => ({
  ...h,
  cred: {
    privateKey: crypto.createPrivateKey({ key: h.privJwk, format: 'jwk' }),
    credId: b64uDecode(h.credId),
    // Fixture counters: the seed registration left sign_count at
    // 2, and every successful ceremony since has ratcheted it
    // (1001 after the first smoke). Start far ahead — only this
    // driver ever presents these credentials.
    nextCount: 100000,
  },
}));

// --external: drive a server someone else started (a profiling
// run, say), identified by --srvpid for the /proc stats. The
// driver then spawns nothing and kills nothing.
const EXTERNAL = args.includes('--external');
const srv = EXTERNAL
  ? { pid: parseInt(arg('--srvpid', '0'), 10), stderr: { on() {} }, stdout: { on() {} }, on() {}, kill() {} }
  : spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(PORT), DB_PATH: DB, RP_ID: 'localhost', ORIGIN: 'http://localhost', PULSE_INTERVAL_MS: String(PULSE_MS) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
let srvErr = '';
srv.stderr.on('data', (d) => { srvErr += d; if (srvErr.length > 20000) srvErr = srvErr.slice(-20000); });
srv.stdout.on('data', () => {});
let srvDead = false;
srv.on('exit', (code) => { srvDead = true; console.log('!! SERVER EXITED code=' + code); });

function srvStats() {
  try {
    const stat = fs.readFileSync(`/proc/${srv.pid}/stat`, 'utf8').split(' ');
    const rss = fs.readFileSync(`/proc/${srv.pid}/status`, 'utf8').match(/VmRSS:\s+(\d+) kB/);
    return { cpuTicks: parseInt(stat[13], 10) + parseInt(stat[14], 10), rssMB: rss ? +(rss[1] / 1024).toFixed(1) : -1 };
  } catch { return null; }
}

const live = new Map(); // idx -> session
const totals = { pulses: 0, pulseDeaths: 0, closed: 0, enters: 0, enterFails: 0, wsFails: 0 };
const canary = { gaps: [], last: 0 };

// A load-driver socket: count and DISCARD. (The test helper's
// tryConnect keeps every message forever — right for a test,
// fatal for a load rig: at ~118 KB/s per hero the retained
// messages OOM-killed the first full run's driver, not the game.)
function connectRaw(ticket) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${WSBASE}/?ticket=${encodeURIComponent(ticket)}`);
    let opened = false;
    ws.once('open', () => { opened = true; resolve({ opened: true, ws }); });
    ws.once('error', () => { if (!opened) resolve({ opened: false, ws }); });
    ws.once('close', () => { if (!opened) resolve({ opened: false, ws }); });
  });
}

function behave(idx, s) {
  const rnd = (a, b) => a + Math.random() * (b - a);
  s.timers = [];
  const mv = () => {
    if (s.dead) return;
    const a = Math.random() * Math.PI * 2, sp = Math.random() < 0.25 ? 0 : 1;
    try { s.conn.ws.send(JSON.stringify({ t: 'mv', x: +(Math.cos(a) * sp).toFixed(3), y: +(Math.sin(a) * sp).toFixed(3) })); } catch { /* gone */ }
    s.timers.push(setTimeout(mv, rnd(1200, 3000)));
  };
  const act = () => { if (s.dead) return; try { s.conn.ws.send(JSON.stringify({ t: 'act' })); } catch { /* gone */ } s.timers.push(setTimeout(act, rnd(7000, 20000))); };
  const hit = () => { if (s.dead) return; try { s.conn.ws.send(JSON.stringify({ t: 'hit' })); } catch { /* gone */ } s.timers.push(setTimeout(hit, rnd(9000, 25000))); };
  mv(); act(); hit();
}

async function connectHero(idx) {
  const h = heroes[idx];
  let ticket;
  try {
    ticket = await enterPlayer(BASE, h.cred); // enterPlayer returns the ticket string itself
  } catch { totals.enterFails++; return null; }
  const conn = await connectRaw(ticket);
  if (!conn.opened) { totals.wsFails++; return null; }
  totals.enters++;
  {
    const s = { conn, dead: false, msgs: 0, bytes: 0, timers: [] };
    conn.ws.on('message', (data) => {
      const str = data.toString();
      s.msgs++; s.bytes += str.length;
      // Only two message kinds need parsing: the pulse (answer
      // it) and, for the canary, the state feed (time it).
      if (str.includes('"pulse"')) {
        let m = null; try { m = JSON.parse(str); } catch { /* not json */ }
        if (m && m.t === 'pulse') {
          totals.pulses++;
          try {
            const a = buildAssertion(h.cred, { challenge: b64uDecode(m.challenge) });
            conn.ws.send(JSON.stringify({ t: 'pulse', pid: m.pid, auth: b64uEncode(a.authenticatorData), cdj: b64uEncode(a.clientDataJSON), sig: b64uEncode(a.signature) }));
          } catch { /* answer failed */ }
        }
      }
      if (idx === 0 && str.slice(0, 8) === '{"t":"s"') {
        const now = Date.now();
        if (canary.last) canary.gaps.push(now - canary.last);
        canary.last = now;
      }
    });
    conn.ws.on('close', () => {
      if (!s.dead) { s.dead = true; totals.closed++; live.delete(idx); for (const t of s.timers) clearTimeout(t); }
    });
    live.set(idx, s);
    if (idx !== 0) behave(idx, s);
    return s;
  }
}

const pct = (arr, q) => { if (!arr.length) return -1; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

(async () => {
  for (let i = 0; i < 60; i++) { try { const r = await fetch(BASE + '/healthz'); if (r.ok) break; } catch { /* wait */ } await sleep(250); }
  console.log(`server up (pid ${srv.pid}), pulse every ${PULSE_MS}ms, hold ${HOLD_S}s per stage`);
  const report = [];
  let prev = srvStats(), prevT = Date.now();
  const attempted = new Set();
  for (const target of STAGES) {
    // Ramp: connect the increment in index order, in batches of
    // 25 with a breath between — a human-ish arrival rate, so the
    // steady state is what gets measured, not the thundering herd.
    while (live.size < target) {
      const batch = [];
      for (let i = 0; i < heroes.length && batch.length < 25 && live.size + batch.length < target; i++) {
        if (live.has(i) || attempted.has(i)) continue;
        attempted.add(i);
        batch.push(connectHero(i));
      }
      if (!batch.length) break;
      await Promise.all(batch);
      await sleep(1000);
      if (srvDead) break;
    }
    await sleep(3000);
    console.log(`stage ${target}: ramp done — live=${live.size} enters=${totals.enters} fails=${totals.enterFails}`);
    // Hold: sample server + canary.
    canary.gaps = [];
    const msg0 = new Map([...live.entries()].map(([i, s]) => [i, { m: s.msgs, b: s.bytes }]));
    const t0 = Date.now();
    let cpuMin = Infinity, cpuMax = 0, rssMax = 0;
    while (Date.now() - t0 < HOLD_S * 1000) {
      await sleep(5000);
      const st = srvStats(), now = Date.now();
      if (st && prev) {
        const cpuPct = ((st.cpuTicks - prev.cpuTicks) / 100) / ((now - prevT) / 1000) * 100;
        cpuMin = Math.min(cpuMin, cpuPct); cpuMax = Math.max(cpuMax, cpuPct);
        rssMax = Math.max(rssMax, st.rssMB);
        prev = st; prevT = now;
      }
      if (srvDead) break;
    }
    let dm = 0, db = 0, n = 0;
    for (const [i, s] of live.entries()) { const a = msg0.get(i); if (a) { dm += s.msgs - a.m; db += s.bytes - a.b; n++; } }
    const secs = (Date.now() - t0) / 1000;
    const row = {
      stage: target, live: live.size, secs: +secs.toFixed(0),
      canaryGapP50: pct(canary.gaps, 0.5), canaryGapP95: pct(canary.gaps, 0.95), canaryGapMax: Math.max(...canary.gaps, -1),
      srvCpuMaxPct: +cpuMax.toFixed(0), srvRssMaxMB: rssMax,
      msgsPerHeroPerSec: n ? +(dm / n / secs).toFixed(2) : 0, kbPerHeroPerSec: n ? +(db / n / secs / 1024).toFixed(2) : 0,
      pulses: totals.pulses, closed: totals.closed, enterFails: totals.enterFails, srvDead,
    };
    report.push(row);
    console.log(JSON.stringify(row));
    if (srvDead) { console.log('server stderr tail:\n' + srvErr.slice(-3000)); break; }
  }
  console.log('FINAL ' + JSON.stringify({ report, totals }, null, 1));
  for (const [, s] of live) { try { s.conn.ws.close(); } catch { /* gone */ } }
  srv.kill('SIGTERM');
  await sleep(800);
  process.exit(0);
})().catch((e) => { console.error('LOAD FAIL', e); try { srv.kill('SIGKILL'); } catch { /* gone */ } process.exit(1); });

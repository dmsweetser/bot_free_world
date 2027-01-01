'use strict';
// Item 42 seed phase (Daniel, Jan 1, 2027): build the 500-hero
// world the load test will try to kill the game with — through
// the app's own doors only. Heroes register through the real
// HTTP passkey ceremony (test fixtures); plots are claimed
// through the store; when every plot in every town is taken,
// the next hero's arrival founds a new town through the
// server's own foundTown — the trigger maybeFoundTown checks
// (all plots claimed), replicated exactly. Every founding is
// timed, towns 15-21 most of all: a founding copies the whole
// grid, so its cost grows with the world.
//
// Writes: the seeded DB (path from argv[2], default
// /tmp/bfw-perf.db) and a hero manifest with fixture keys at
// /tmp/bfw-perf-heroes.json — throwaway credentials for a
// throwaway world, kept in /tmp, never in the repo.
process.chdir(__dirname + '/../..');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { makeCredential, registerPlayer, startTestServer } = require('../helper');
const { b64uEncode } = require('../../lib/b64u');

const DB = process.argv[2] || '/tmp/bfw-perf.db';
const N = parseInt(process.argv[3] || '500', 10);
const CLS = ['wayfarer', 'lorekeeper', 'warden', 'gardener'];
for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB + s); } catch { /* fresh */ } }

(async () => {
  const t00 = Date.now();
  const { handle, base } = await startTestServer({ dbPath: DB, pulseIntervalMs: 3_600_000 });
  const store = handle.store;
  const world = handle.internals.world;
  const heroes = [];
  const foundings = [];
  let regMs = 0;
  for (let i = 0; i < N; i++) {
    const name = 'Perf' + String(i + 1).padStart(3, '0');
    const cred = makeCredential();
    const t0 = Date.now();
    const reg = await registerPlayer(base, cred, name, CLS[i % 4]);
    regMs += Date.now() - t0;
    const pid = store.getCredential(reg.credId).player_id;
    // A free plot anywhere? If not, this newcomer's arrival
    // founds the next town (maybeFoundTown's exact condition).
    let plot = world.plots.find((pl) => !store.homesteadByPlot(pl.plot_id));
    if (!plot) {
      const tf = Date.now();
      handle.internals.foundTown(pid);
      foundings.push({ town: world.towns.length, ms: Date.now() - tf, worldW: world.w, worldH: world.h, plots: world.plots.length });
      plot = world.plots.find((pl) => !store.homesteadByPlot(pl.plot_id));
    }
    store.claimPlot(plot.plot_id, pid);
    store.setLastPos(pid, plot.x + 2.5, plot.y + 1.5);
    store.addSeed(pid, 'garden', 1);
    store.addStack(pid, 'berries', 2);
    heroes.push({
      name, cls: CLS[i % 4], id: pid, plot: plot.plot_id,
      credId: reg.credId,
      privJwk: cred.privateKey.export({ format: 'jwk' }),
      pubJwk: cred.publicKey.export({ format: 'jwk' }),
    });
    if ((i + 1) % 100 === 0) console.log(`seeded ${i + 1}/${N} — towns ${world.towns.length}, world ${world.w}x${world.h}`);
  }
  fs.writeFileSync('/tmp/bfw-perf-heroes.json', JSON.stringify(heroes));
  console.log(JSON.stringify({
    heroes: heroes.length, towns: world.towns.length, plots: world.plots.length,
    worldW: world.w, worldH: world.h, tiles: world.w * world.h,
    regAvgMs: +(regMs / N).toFixed(2), totalMs: Date.now() - t00, foundings,
  }, null, 1));
  handle.close();
  process.exit(0);
})().catch((e) => { console.error('SEED FAIL', e); process.exit(1); });

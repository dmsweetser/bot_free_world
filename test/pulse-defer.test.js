'use strict';
// The pulse deferral (Daniel, Dec 31, 2026): "don't force a
// verification when a user is in danger." The presence pulse must
// not be issued while the server's own combat simulation sees the
// hero in danger — a blow dealt or taken within the danger window,
// or a hostile monster engaged with them. It waits, reconsiders on
// the recheck cadence, and lands the moment they are safe — but the
// wait is capped, so unending combat delays the proof of presence
// by minutes at most, never forever. The client cannot claim
// danger; nothing here is stored.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');

const FAST = {
  pulseIntervalMs: 300,
  pulseTimeoutMs: 60_000, // nobody is removed mid-test; deadlines are not what is on trial
  pulseDangerMs: 1200,
  pulseRecheckMs: 100,
  pulseDeferCapMs: 10_000,
};

async function joinHero(t, overrides = {}) {
  const ctx = await startTestServer({ ...FAST, ...overrides });
  t.after(() => ctx.handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(ctx.base, cred);
  const conn = await tryConnect(ctx.wsBase, ticket);
  assert.equal(conn.opened, true);
  const p = [...ctx.handle.internals.players.values()][0];
  assert.ok(p, 'hero is in the world');
  // The staging ground is the wilds, not the green: since the
  // combat & camera round, town ground is absolute sanctuary and a
  // hero standing on it is in no danger at all — so a fight staged
  // there could never hold a pulse, which is the law working, not
  // the deferral failing. The hero steps out to open country, and
  // every monster is parked far away, so the only danger in these
  // tests is the danger each test stages for itself. (Assertions
  // below are unchanged from the round that built the deferral.)
  p.x = 20.5; p.y = 20.5;
  {
    let i = 0;
    const until = Date.now() + 600_000;
    for (const m of ctx.handle.internals.monsters) {
      m.x = 3.5 + (i % 8); m.y = 3.5; i++;
      m.moveCdUntil = until; m.biteCdUntil = until;
    }
  }
  // Park the cadence: nothing is due until the test says so.
  p.nextPulseAt = Date.now() + 600_000;
  p.pulseDeferredSince = 0;
  await new Promise((r) => setTimeout(r, 250)); // settle past any join-time scheduling
  conn.msgs.length = 0;
  const pulses = () => conn.msgs.filter((m) => m.t === 'pulse').length;
  return { ...ctx, conn, p, pulses };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('pulse deferral: a safe hero is asked on the normal cadence', async (t) => {
  const { handle, p, pulses } = await joinHero(t);
  assert.equal(handle.internals.inDanger(p, Date.now()), false, 'open country with no foe near is not danger');
  p.nextPulseAt = Date.now(); // due now
  await waitFor(() => pulses() === 1, 3000);
});

test('pulse deferral: combat holds the pulse back, and safety releases it promptly', async (t) => {
  const { p, pulses } = await joinHero(t);
  // A fight that keeps renewing itself: a blow every 150 ms.
  p.lastCombatAt = Date.now();
  const fight = setInterval(() => { p.lastCombatAt = Date.now(); }, 150);
  p.nextPulseAt = Date.now(); // the pulse falls due mid-fight
  await sleep(900);
  assert.equal(pulses(), 0, 'no pulse is issued while the hero is in danger');
  assert.ok(p.pulseDeferredSince > 0, 'the asking is marked as held back');
  clearInterval(fight);
  const stoppedAt = Date.now();
  await waitFor(() => pulses() === 1, 5000);
  const waited = Date.now() - stoppedAt;
  assert.ok(waited < 1200 + 1500, `the pulse landed promptly once safe (${waited} ms after the last blow)`);
});

test('pulse deferral: the cap — unending combat cannot hold the pulse past it', async (t) => {
  const { p, pulses } = await joinHero(t, { pulseDeferCapMs: 2000 });
  p.lastCombatAt = Date.now();
  const fight = setInterval(() => { p.lastCombatAt = Date.now(); }, 150);
  const dueAt = Date.now();
  p.nextPulseAt = dueAt; // due now, and the fight never stops
  await waitFor(() => pulses() === 1, 8000);
  clearInterval(fight);
  const held = Date.now() - dueAt;
  assert.ok(held >= 1800, `the pulse really was held back (${held} ms)`);
  assert.ok(held < 2000 + 1300, `the cap released it on time (${held} ms, cap 2000)`);
});

test('pulse deferral: an engaged monster is danger, even with no blows struck', async (t) => {
  const { handle, p, pulses } = await joinHero(t);
  const m = handle.internals.monsters[0];
  // Held in place within its hunting reach of the hero, but beyond
  // its bite — engaged, pursuing, and never landing a blow.
  Object.assign(m, {
    deadUntil: 0, hp: m.maxHp,
    x: p.x + 2.5, y: p.y,
    moveCdUntil: Date.now() + 60_000, biteCdUntil: Date.now() + 60_000,
  });
  p.lastCombatAt = 0; // no combat on the clock at all
  assert.equal(handle.internals.inDanger(p, Date.now()), true, 'a monster on the hunt is danger');
  p.nextPulseAt = Date.now();
  await sleep(700);
  assert.equal(pulses(), 0, 'no pulse while a monster is engaged with the hero');
  m.x = p.x + 40; // the hunt is broken off
  assert.equal(handle.internals.inDanger(p, Date.now()), false);
  await waitFor(() => pulses() === 1, 3000);
});

test('pulse deferral: a client claiming danger changes nothing', async (t) => {
  const { conn, p, pulses } = await joinHero(t);
  conn.ws.send(JSON.stringify({ t: 'danger' }));
  conn.ws.send(JSON.stringify({ t: 'indanger', v: true }));
  conn.ws.send(JSON.stringify({ t: 'pulse', pid: p.id, auth: '', cdj: '', sig: '' })); // a fake answer to nothing
  await sleep(200);
  p.nextPulseAt = Date.now(); // due, and the hero is perfectly safe
  await waitFor(() => pulses() === 1, 3000);
  assert.equal(conn.ws.readyState, 1, 'the hero is still in the world');
});

test('pulse deferral: the scheduling state is memory only — nothing reaches the store', async (t) => {
  const { handle, p, pulses } = await joinHero(t);
  p.lastCombatAt = Date.now();
  const fight = setInterval(() => { p.lastCombatAt = Date.now(); }, 150);
  p.nextPulseAt = Date.now();
  await sleep(500);
  clearInterval(fight);
  assert.equal(pulses(), 0);
  const row = handle.store.getPlayer(p.id);
  for (const k of ['lastCombatAt', 'nextPulseAt', 'pulseDeferredSince', 'last_combat_at', 'next_pulse_at']) {
    assert.ok(!(k in row), `the players row carries no ${k}`);
  }
});

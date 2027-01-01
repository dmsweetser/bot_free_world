// Item 61 (Daniel, Jan 1, 2027): the ladder climbs to 50.
// Pins: every class offers a pair at every rung 2–50; every
// long-ladder boon is born honest (item 60's rule — only wired
// fx keys, so no new boon's spec confesses a silent part); the
// body's growth tapers as designed; a level-10 hero under the
// new law is mid-climb, not an elder (nobody demoted, nobody
// promoted — the road ahead is simply longer).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, registerPlayer, makeCredential, tryConnect, waitFor } = require('./helper');
const { BOONS, BOON_BY_ID, specOfBoon } = require('../server');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('the long ladder: pairs at every rung, new boons born honest, the taper holds', async (t) => {
  for (const [cls, pairs] of Object.entries(BOONS)) {
    assert.equal(pairs.length, 49, `${cls} offers a pair at every rung 2–50`);
    for (const pair of pairs) for (const b of pair) assert.ok(BOON_BY_ID[b.id], `${b.id} is in the book`);
  }
  const long = Object.values(BOON_BY_ID).filter((b) => /^(gardener|wayfarer|warden|lorekeeper)-/.test(b.id));
  assert.equal(long.length, 320, 'the long ladder adds 320 boons');
  for (const b of long) assert.doesNotMatch(specOfBoon(b), /not true yet/, `${b.id} is born honest`);

  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const I = handle.internals;
  // The taper, in figures: a warden (base 40 hp, 6 atk).
  const fake = (level) => ({ cls: 'warden', level, boons: [], fx: {}, wDef: null, aDef: null });
  assert.equal(I.maxHp(fake(1)), 40);
  assert.equal(I.maxHp(fake(10)), 40 + 54, 'health through 10 as ever');
  assert.equal(I.maxHp(fake(11)), 40 + 56, 'then +2 a rung');
  assert.equal(I.maxHp(fake(50)), 40 + 134, 'the top: base +134, not +294');
  // A level-10 hero is mid-climb now: standing banks toward 11,
  // no overflow — the Tending opens only at 50.
  const { ticket } = await registerPlayer(base, makeCredential(), 'MidClimb', 'wayfarer');
  const conn = await tryConnect(wsBase, ticket);
  t.after(() => { try { conn.ws.close(); } catch {} });
  await waitFor(() => [...I.players.values()].some((q) => q.name === 'MidClimb'));
  const p = [...I.players.values()].find((q) => q.name === 'MidClimb');
  p.level = 10; p.pending = 0; p.xp = 0; p.overflow = 0;
  const g = I.monsters.find((m) => m.kind === 0 && !m.alpha);
  for (let i = 0; i < 16 && p.pending === 0 && p.xp === 0; i++) {
    p.x = g.x - 1; p.y = g.y; g.hp = 1; p.face = { x: 1, y: 0 };
    conn.ws.send(JSON.stringify({ t: 'hit' }));
    await sleep(300);
  }
  assert.equal(p.overflow, 0, 'no overflow at 10 under the new law');
  assert.ok(p.xp > 0 || p.pending > 0, 'standing banks toward rung 11');
});

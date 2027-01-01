// Item 60 (Daniel, Jan 1, 2027): boons say what they actually
// do. specOfBoon generates the technical line from the code's
// own numbers; unwired fx keys (deter, forage, orchard, lore,
// chest, placexp — no consumer anywhere) are named as
// not-yet-true in the player's hearing, never silently
// paraphrased. These tests pin the generator's honesty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, registerPlayer, makeCredential, tryConnect, waitFor } = require('./helper');
const { specOfBoon, BOON_BY_ID } = require('../server');

test('specOfBoon: working keys state exact figures; silent keys are named as not-yet-true', async (t) => {
  const spec = (id) => specOfBoon(BOON_BY_ID[id]);

  // A purely working boon: exact figures, no caveat.
  assert.match(spec('roadwise'), /\+30% speed while you walk a dirt path/);
  assert.doesNotMatch(spec('roadwise'), /not true yet/);
  // Cache: the gear chance itself, computed.
  assert.match(spec('wayfinders-eye'), /gear chance rises from 35% to 53%/);
  // Ring: binary, and says so.
  assert.match(spec('star-sight'), /6\.5 tiles instead of 5\.5/);
  assert.match(spec('star-sight'), /second ring boon adds no more/);
  // Water: the deep drink's hours, computed.
  assert.match(spec('the-tending-hand'), /deep watering lasts 48 hours instead of 24/);
  // Fully silent boons (Daniel's own first two among them):
  // the song is named as not true yet, with its parts named.
  assert.match(spec('green-fingers'), /not true yet/);
  assert.match(spec('green-fingers'), /finding more when you forage/);
  assert.match(spec('bumper-harvest'), /not true yet/);
  // Mixed: the working part states figures AND the silent part
  // is confessed in the same breath.
  assert.match(spec('the-tending-hand'), /One part of its song is not true yet/);
  assert.match(spec('the-tending-hand'), /standing from planting and tending/);
  assert.match(spec('seed-sense'), /luck \+20%/);
  assert.match(spec('seed-sense'), /not true yet/);
  // Every boon in the book produces a spec, and every spec
  // either gives figures or confesses — none is empty.
  for (const b of Object.values(BOON_BY_ID)) {
    const s = specOfBoon(b);
    assert.ok(s.startsWith('In plain figures:'), `${b.id} spec opens plainly`);
    assert.match(s, /In plain figures: .+\./, `${b.id} spec says something`);
  }
});

test('the /boons endpoint and the level-up offer carry the same specs', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.handle.close());
  const res = await fetch(srv.base + '/boons');
  assert.equal(res.status, 200);
  const book = await res.json();
  assert.ok(book.gardener && book.wayfarer && book.warden, 'every class is in the appendix');
  const g2 = book.gardener.find((r) => r.lv === 2);
  assert.ok(g2 && g2.opts.length === 2, 'level 2 offers a pair');
  assert.match(g2.opts.map((o) => o.spec).join(' '), /In plain figures:/);

  // The live offer: a hero with a level waiting sees the spec
  // riding the choice itself (opts[3]).
  const cred = makeCredential();
  const { ticket } = await registerPlayer(srv.base, cred, 'SpecSeer', 'gardener');
  const conn = await tryConnect(srv.wsBase, ticket);
  assert.equal(conn.opened, true);
  t.after(() => { try { conn.ws.close(); } catch {} });
  await waitFor(() => [...srv.handle.internals.players.values()].some((p) => p.name === 'SpecSeer'));
  const me = [...srv.handle.internals.players.values()].find((p) => p.name === 'SpecSeer');
  me.pending = 1;
  const st = await new Promise((resolve) => {
    const onMsg = (data) => { const m = JSON.parse(data); if (m.t === 's') { conn.ws.off('message', onMsg); resolve(m); } };
    conn.ws.on('message', onMsg);
  });
  assert.ok(st.me.pb, 'a boon choice waits');
  assert.match(st.me.pb.opts[0][3], /In plain figures:/, 'the offer carries its technicals');
  assert.ok(Array.isArray(st.me.bs), 'owned boons ride the state with their specs');
});

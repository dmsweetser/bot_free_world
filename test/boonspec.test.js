// Item 60 (Daniel, Jan 1, 2027): boons say what they actually
// do. specOfBoon generates the technical line from the code's
// own numbers; unwired fx keys (deter, forage, orchard, lore,
// chest, placexp — no consumer anywhere) are named as
// not-yet-true in the player's hearing, never silently
// paraphrased. These tests pin the generator's honesty.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, registerPlayer, makeCredential, tryConnect, waitFor } = require('./helper');
const { specOfBoon, specShortOfBoon, BOON_BY_ID } = require('../server');

test('specOfBoon: working keys state exact figures — and after item 69, nothing in the book is silent', async (t) => {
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
  // Item 69: the silent boons are GONE from the book (Daniel's
  // own Green Fingers and Bumper Harvest among them), and the
  // eight mixed boons shed their dead keys — their true effects
  // unchanged, their specs now clean.
  for (const id of ['green-fingers', 'bumper-harvest', 'the-orchard-provides', 'trailcraft', 'orchard-elder', 'deep-lore']) {
    assert.equal(BOON_BY_ID[id], undefined, `${id} was removed`);
  }
  assert.match(spec('the-tending-hand'), /deep watering lasts 48 hours/);
  assert.doesNotMatch(spec('the-tending-hand'), /not true yet/);
  assert.match(spec('seed-sense'), /luck \+20%/);
  assert.doesNotMatch(spec('seed-sense'), /not true yet/);
  // The whole book: every spec gives figures, none confesses.
  for (const b of Object.values(BOON_BY_ID)) {
    const s = specOfBoon(b);
    assert.ok(s.startsWith('In plain figures:'), `${b.id} spec opens plainly`);
    assert.match(s, /In plain figures: .+\./, `${b.id} spec says something`);
    assert.doesNotMatch(s, /not true yet/, `${b.id} does everything it claims`);
  }
});

test('item 70: the short technical line — same truth, a glance long', async (t) => {
  assert.equal(specShortOfBoon(BOON_BY_ID['seed-sense']), 'luck +20%');
  assert.equal(specShortOfBoon(BOON_BY_ID['the-tending-hand']), 'deep drink 48h');
  assert.equal(specShortOfBoon(BOON_BY_ID['star-sight']), 'cache gear 53% · light 6.5');
  assert.match(specShortOfBoon(BOON_BY_ID['wayfinders-eye']), /cache gear 53%/);
  for (const b of Object.values(BOON_BY_ID)) {
    const short = specShortOfBoon(b);
    assert.ok(short.length > 0, `${b.id} has a short line`);
    assert.ok(short.length < specOfBoon(b).length, `${b.id}: the short line is shorter than the full spec`);
    assert.doesNotMatch(short, /In plain figures/, `${b.id}: the short line drops the preamble`);
  }
});

test('the /boons endpoint and the level-up offer carry the same specs', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.handle.close());
  const res = await fetch(srv.base + '/boons');
  assert.equal(res.status, 200);
  const book = await res.json();
  assert.ok(book.gardener && book.wayfarer && book.warden, 'every class is in the appendix');
  // Item 69 in the appendix: the gardener's level 2 was a pair
  // of silent boons — the rung now reads bare, in the open.
  const g2 = book.gardener.find((r) => r.lv === 2);
  assert.ok(g2 && g2.bare === true && g2.opts.length === 0, 'gardener level 2 is an emptied rung, named as such');
  const w2 = book.warden.find((r) => r.lv === 2);
  assert.ok(w2 && w2.opts.length === 2, 'untouched rungs still offer their pair');
  assert.match(w2.opts.map((o) => o.spec).join(' '), /In plain figures:/);

  // The live offer: a hero with a level waiting sees the spec
  // riding the choice itself (opts[3]).
  const cred = makeCredential();
  const { ticket } = await registerPlayer(srv.base, cred, 'SpecSeer', 'warden');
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

test('item 69: a bare rung lands its level with no boon, and says why', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.handle.close());
  const cred = makeCredential();
  const { ticket } = await registerPlayer(srv.base, cred, 'BareRung', 'gardener');
  const conn = await tryConnect(srv.wsBase, ticket);
  assert.equal(conn.opened, true);
  t.after(() => { try { conn.ws.close(); } catch {} });
  await waitFor(() => [...srv.handle.internals.players.values()].some((p) => p.name === 'BareRung'));
  const me = [...srv.handle.internals.players.values()].find((p) => p.name === 'BareRung');
  // A fresh gardener's first rung (level 2) held Orchard Hand
  // and Green Fingers — both silent, both removed.
  me.pending = 1;
  const st = await new Promise((resolve) => {
    const onMsg = (data) => { const m = JSON.parse(data); if (m.t === 's' && m.me.pb) { conn.ws.off('message', onMsg); resolve(m); } };
    conn.ws.on('message', onMsg);
  });
  assert.equal(st.me.pb.bare, true, 'the offer names the rung bare');
  assert.equal(st.me.pb.opts.length, 0, 'and offers nothing');
  conn.ws.send(JSON.stringify({ t: 'boon', i: 0 }));
  await waitFor(() => me.level === 2 && me.pending === 0);
  assert.deepEqual(me.boons, [], 'no boon was granted — and none was pretended');
});

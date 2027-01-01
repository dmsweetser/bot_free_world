'use strict';
// The features round (Dec 31, 2026): heroes return to where they
// left off; a hero can delete themselves and everything tied to
// them; and sponsored notices run a real pipeline — review, payment
// (Stripe Checkout when configured), and only then the board. The
// Stripe half is proven against a stub client whose webhook
// verification does the genuine HMAC work, so signatures are really
// checked and really fail when tampered with. All local, as always.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {
  makeCredential, buildAssertion, post, registerPlayer, enterPlayer,
  tryConnect, waitFor, startTestServer,
} = require('./helper');
const { b64uEncode, b64uDecode } = require('../lib/b64u');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const notes = (conn) => conn.msgs.filter((m) => m.t === 'note').map((m) => m.text);

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket, credId } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  const playerId = handle.store.getCredential(credId).player_id;
  await waitFor(() => handle.internals.players.has(playerId));
  return { conn, p: handle.internals.players.get(playerId), playerId, credId };
}

async function authorLogin(base, cred) {
  const start = await post(base, '/auth/author/start', { credId: b64uEncode(cred.credId) });
  if (start.status !== 200) return { status: start.status };
  const challenge = b64uDecode(start.json.publicKey.challenge);
  const a = buildAssertion(cred, { challenge });
  const fin = await post(base, '/auth/author/finish', {
    session: start.json.session,
    response: {
      id: b64uEncode(cred.credId),
      authenticatorData: b64uEncode(a.authenticatorData),
      clientDataJSON: b64uEncode(a.clientDataJSON),
      signature: b64uEncode(a.signature),
    },
  });
  return { status: fin.status, token: fin.json?.token };
}
const decide = (base, token, id, action) => fetch(base + '/author/api/decide', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
  body: JSON.stringify({ id, action }),
});

// ---------------------------------------------------------------------------
// Returning to the spot
// ---------------------------------------------------------------------------

test('a hero returns to where they left the world', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const cred = makeCredential();
  const { conn, p, playerId } = await joinPlayer(handle, base, wsBase, cred, 'Wanderer');
  // Stand deep in the wilds — open floor, far from any green.
  const { tileAt } = handle.internals;
  let spot = null;
  outer: for (let y = 4; y < 58; y++) for (let x = 4; x < 58; x++) {
    if (tileAt(x, y) !== '.') continue;
    if (Math.max(Math.abs(x - 28), Math.abs(y - 30)) < 15) continue;
    spot = { x: x + 0.5, y: y + 0.5 }; break outer;
  }
  assert.ok(spot, 'the Vale has far country to stand in');
  Object.assign(p, spot);
  conn.ws.close();
  await waitFor(() => {
    const r = handle.store.getPlayer(playerId);
    return r && r.last_x != null && Math.abs(r.last_x - spot.x) < 0.001 && Math.abs(r.last_y - spot.y) < 0.001;
  });
  // Re-enter: the new body stands exactly where the old one left off.
  const ticket = await enterPlayer(base, cred);
  const conn2 = await tryConnect(wsBase, ticket);
  assert.equal(conn2.opened, true);
  await waitFor(() => handle.internals.players.has(playerId));
  const p2 = handle.internals.players.get(playerId);
  assert.ok(Math.abs(p2.x - spot.x) < 0.001 && Math.abs(p2.y - spot.y) < 0.001,
    `returned to ${p2.x},${p2.y} — the spot was ${spot.x},${spot.y}`);
  conn2.ws.close();
});

test('a spot that no longer stands falls back to the green; newcomers are unchanged', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const cred = makeCredential();
  const { conn, playerId } = await joinPlayer(handle, base, wsBase, cred, 'Rooted');
  conn.ws.close();
  await waitFor(() => handle.store.getPlayer(playerId).last_x != null);
  // The recorded spot is now inside a tree — no standing there.
  const { tileAt } = handle.internals;
  const W = handle.internals.world;
  let tree = null;
  outer: for (let y = 2; y < W.h - 2; y++) for (let x = 2; x < W.w - 2; x++) {
    if (tileAt(x, y) === 'T') { tree = { x: x + 0.5, y: y + 0.5 }; break outer; }
  }
  assert.ok(tree);
  handle.store.db.prepare('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?').run(tree.x, tree.y, playerId);
  const ticket = await enterPlayer(base, cred);
  const conn2 = await tryConnect(wsBase, ticket);
  await waitFor(() => handle.internals.players.has(playerId));
  const p2 = handle.internals.players.get(playerId);
  const green = W.towns[0];
  assert.ok(Math.hypot(p2.x - (green.cx + 0.5), p2.y - (green.cy + 0.5)) < 9, `fell back near the green, not into the tree (${p2.x},${p2.y})`);
  conn2.ws.close();
  // A newcomer still wakes on the newest town's green.
  const fresh = await joinPlayer(handle, base, wsBase, makeCredential(), 'Firststep');
  const towns = handle.store.allTowns();
  const home = towns[towns.length - 1];
  assert.ok(Math.hypot(fresh.p.x - (home.cx + 0.5), fresh.p.y - (home.cy + 0.5)) < 9,
    'newcomers spawn at the frontier green, as ever');
  fresh.conn.ws.close();
});

// ---------------------------------------------------------------------------
// Self-delete
// ---------------------------------------------------------------------------

test('delete my hero: every row keyed to the hero goes; the world and others stay', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const store = handle.store;
  const credA = makeCredential();
  const a = await joinPlayer(handle, base, wsBase, credA, 'Doomed', 'gardener');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Survivor', 'warden');
  const A = a.playerId, B = b.playerId;
  // Give A a life worth sweeping: a homestead with a planting, seeds,
  // gear of their own, a gift resting in the chest, ledger lines,
  // standing, a cache claim, a notice, a remembered map, a barn trip.
  const plots = store.allPlots();
  store.claimPlot(plots[0].plot_id, A);
  store.addPlanting(plots[0].plot_id, plots[0].x + 1, plots[0].y + 1, 'garden', Date.now());
  store.claimPlot(plots[1].plot_id, B);
  store.addSeed(A, 'garden', 3);
  const ownBlade = store.addGear('vale-longknife', { ownerId: A });
  const gifted = store.addGear('short-bow', { ownerId: A });
  store.moveGearToTown(gifted.id, 1); // resting in the Vale's chest — the town's now
  const bGear = store.addGear('bright-sword', { ownerId: B });
  store.chestLedgerAdd(1, A, 'Doomed', 'sapling', 1, 'gave', Date.now());
  store.chestLedgerAdd(1, B, 'Survivor', 'garden', 2, 'gave', Date.now());
  store.addChestStanding(A, '2026-12-31', 2);
  // A town A's arrival founded (the second town in this world) —
  // founded before the cache claim, since notables ride new towns.
  handle.internals.foundTown(A);
  const town2 = store.allTowns()[1];
  assert.equal(town2.created_for, A);
  const notable = store.allNotables()[0];
  assert.ok(notable, 'the new town brought notables with it');
  store.claimNotable(notable.id, A);
  const adA = store.addAd(A, 'Doomed', null, 'Doomed’s pies, Saturdays', Date.now());
  const adB = store.addAd(B, 'Survivor', null, 'Survivor’s pies, Sundays', Date.now());
  store.setSeen(A, 1, Buffer.alloc(64, 1));
  const proj = handle.internals.project();
  store.addProjectTrip(proj.id, A);
  // The deed: one message from inside A's own session.
  a.conn.ws.send(JSON.stringify({ t: 'delhero' }));
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'deleted'));
  await waitFor(() => !handle.internals.players.has(A));
  await sleep(150);
  // The hero and every keyed row are gone.
  assert.equal(store.getPlayer(A), null, 'the hero row is gone');
  assert.equal(store.getCredential(a.credId), null, 'the passkey record is gone');
  const count = (sql) => store.db.prepare(sql).get(A).n;
  assert.equal(count('SELECT COUNT(*) AS n FROM homesteads WHERE owner_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM plantings WHERE plot_id = ?'), 0, 'the planting went with the homestead');
  assert.equal(count('SELECT COUNT(*) AS n FROM inventory WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM gear_items WHERE owner_id = ?'), 0);
  assert.equal(store.getGear(ownBlade.id), null, 'their own blade is gone');
  assert.equal(count('SELECT COUNT(*) AS n FROM chest_ledger WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM chest_standing WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM notable_claims WHERE player_id = ?'), 0);
  // …but a sponsored notice is the sponsor's property, not the
  // hero's: it is NOT swept, even by a delete (Daniel's law).
  assert.equal(count('SELECT COUNT(*) AS n FROM ad_submissions WHERE player_id = ?'), 1, 'the sponsored notice survives its hero');
  assert.equal(count('SELECT COUNT(*) AS n FROM seen_tiles WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM project_contributors WHERE player_id = ?'), 0);
  // The world keeps its shape; the name comes out of it.
  assert.equal(store.getGear(gifted.id).town_id, 1, 'the gifted bow stays the town’s');
  assert.equal(store.allTowns().find((x) => x.id === town2.id).created_for, null, 'the founded town stands, founder unnamed');
  assert.equal(store.homesteadByPlot(plots[0].plot_id), null, 'the plot is back in the pool');
  // …and another hero can claim it.
  const c = await joinPlayer(handle, base, wsBase, makeCredential(), 'Heir', 'wayfarer');
  store.claimPlot(plots[0].plot_id, c.playerId);
  assert.equal(store.homesteadByOwner(c.playerId).plot_id, plots[0].plot_id);
  // B is untouched, in every particular.
  assert.ok(store.getPlayer(B), 'the other hero remains');
  assert.equal(store.getGear(bGear.id).owner_id, B);
  assert.equal(store.getAd(adB.id).player_name, 'Survivor');
  assert.ok(store.chestLedgerRecent(1, 10).some((e) => e.player_id === B), 'the survivor’s ledger lines remain');
  assert.equal(store.homesteadByOwner(B).plot_id, plots[1].plot_id);
  // The same passkey begins again, fresh.
  const again = await registerPlayer(base, credA, 'Phoenix', 'wayfarer');
  const newRow = store.getCredential(again.credId);
  assert.ok(newRow && newRow.player_id !== A, 'a new hero stands where the old one did not remain');
  b.conn.ws.close(); c.conn.ws.close();
});

// ---------------------------------------------------------------------------
// Start over (the class redesign): the hero is swept like a delete,
// but the passkey survives and binds a fresh hero.
// ---------------------------------------------------------------------------

test('start over: every row keyed to the hero goes — but the passkey survives and binds a fresh hero', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const store = handle.store;
  const credA = makeCredential();
  const a = await joinPlayer(handle, base, wsBase, credA, 'Weary', 'warden');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Steady', 'gardener');
  const A = a.playerId, B = b.playerId;
  // A life worth sweeping, same as the delete test builds.
  const plots = store.allPlots();
  store.claimPlot(plots[2].plot_id, A);
  store.addPlanting(plots[2].plot_id, plots[2].x + 1, plots[2].y + 1, 'sapling', Date.now());
  store.addSeed(A, 'flowers', 2);
  const ownBlade = store.addGear('bright-sword', { ownerId: A });
  const gifted = store.addGear('the-iron-pot', { ownerId: A });
  store.moveGearToTown(gifted.id, 1); // resting in the Vale's chest — the town's now
  store.chestLedgerAdd(1, A, 'Weary', 'garden', 1, 'gave', Date.now());
  store.addChestStanding(A, '2026-12-31', 2);
  handle.internals.foundTown(A);
  const town2 = store.allTowns()[1];
  assert.equal(town2.created_for, A);
  const notable = store.allNotables()[0];
  store.claimNotable(notable.id, A);
  store.addAd(A, 'Weary', null, 'Weary’s pies, Saturdays', Date.now());
  store.setSeen(A, 1, Buffer.alloc(64, 1));
  const proj = handle.internals.project();
  store.addProjectTrip(proj.id, A);
  // Progress worth losing: level, standing, a boon.
  store.setCharacter(A, { level: 3, xp: 10, renown: 500, boons: ['thornwall'], pending: 0 });

  // The deed: one message from inside A's own session.
  a.conn.ws.send(JSON.stringify({ t: 'restart' }));
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'restarted'));
  await waitFor(() => !handle.internals.players.has(A));
  await sleep(150);
  // The hero and every keyed row are gone — exactly as in a delete.
  assert.equal(store.getPlayer(A), null, 'the hero row is gone');
  const count = (sql) => store.db.prepare(sql).get(A).n;
  assert.equal(count('SELECT COUNT(*) AS n FROM homesteads WHERE owner_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM plantings WHERE plot_id = ?'), 0, 'the planting went with the homestead');
  assert.equal(count('SELECT COUNT(*) AS n FROM inventory WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM gear_items WHERE owner_id = ?'), 0);
  assert.equal(store.getGear(ownBlade.id), null, 'their own blade is gone');
  assert.equal(count('SELECT COUNT(*) AS n FROM chest_ledger WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM chest_standing WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM notable_claims WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM ad_submissions WHERE player_id = ?'), 1, 'the sponsored notice survives a start over too');
  assert.equal(count('SELECT COUNT(*) AS n FROM seen_tiles WHERE player_id = ?'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM project_contributors WHERE player_id = ?'), 0);
  assert.equal(store.getGear(gifted.id).town_id, 1, 'the gifted Pot stays the town’s');
  assert.equal(store.allTowns().find((x) => x.id === town2.id).created_for, null, 'the founded town stands, founder unnamed');
  assert.equal(store.homesteadByPlot(plots[2].plot_id), null, 'the plot is back in the pool');
  // …BUT the credential survives — the one row a delete would take.
  const credRow = store.getCredential(a.credId);
  assert.ok(credRow, 'the passkey record SURVIVES the restart');
  assert.equal(credRow.id, a.credId, 'it is the same credential');
  // Entry with a heroless passkey is told to create, not ticketed.
  const eStart = await post(base, '/auth/enter/start', { credId: a.credId });
  assert.equal(eStart.status, 200);
  const eAssert = buildAssertion(credA, { challenge: b64uDecode(eStart.json.publicKey.challenge) });
  const eFin = await post(base, '/auth/enter/finish', {
    session: eStart.json.session,
    response: {
      id: a.credId,
      authenticatorData: b64uEncode(eAssert.authenticatorData),
      clientDataJSON: b64uEncode(eAssert.clientDataJSON),
      signature: b64uEncode(eAssert.signature),
    },
  });
  assert.equal(eFin.status, 200);
  assert.equal(eFin.json.needsHero, true, 'a heroless passkey is sent to creation');
  assert.equal(eFin.json.ticket, undefined, 'no ticket to an empty chair');
  // The recreate ceremony: same passkey, fresh hero.
  const rStart = await post(base, '/auth/recreate/start', { credId: a.credId, name: 'Renewed', cls: 'gardener', color: 200 });
  assert.equal(rStart.status, 200, JSON.stringify(rStart.json));
  const rAssert = buildAssertion(credA, { challenge: b64uDecode(rStart.json.publicKey.challenge) });
  const rFin = await post(base, '/auth/recreate/finish', {
    session: rStart.json.session,
    response: {
      id: a.credId,
      authenticatorData: b64uEncode(rAssert.authenticatorData),
      clientDataJSON: b64uEncode(rAssert.clientDataJSON),
      signature: b64uEncode(rAssert.signature),
    },
  });
  assert.equal(rFin.status, 200, JSON.stringify(rFin.json));
  const newId = rFin.json.playerId;
  assert.ok(newId && newId !== A, 'a new hero stands in the passkey’s keeping');
  assert.equal(store.getCredential(a.credId).player_id, newId, 'the SAME credential now binds the new hero');
  const fresh = store.getPlayer(newId);
  assert.equal(fresh.name, 'Renewed');
  assert.equal(fresh.class, 'gardener');
  assert.equal(fresh.level, 1, 'fresh at level 1');
  assert.equal(fresh.renown, 0);
  assert.deepEqual(JSON.parse(fresh.boons), [], 'no boons carried over');
  // The ticket works: the new hero walks in, a stranger with a
  // familiar key — starters in hand, nothing else.
  const conn2 = await tryConnect(wsBase, rFin.json.ticket);
  assert.equal(conn2.opened, true);
  await waitFor(() => handle.internals.players.has(newId));
  const p2 = handle.internals.players.get(newId);
  assert.equal(p2.level, 1);
  assert.deepEqual(store.gearOf(newId).map((g) => g.def).sort(), ['cloth-coat', 'hedge-knife'], 'starters only — the old pack is gone');
  conn2.ws.close();
  // And a passkey that HAS a hero cannot use the recreate door.
  const busy = await post(base, '/auth/recreate/start', { credId: a.credId, name: 'Usurper', cls: 'warden' });
  assert.equal(busy.status, 409, 'a living hero’s passkey is refused at the recreate door');
  // B is untouched throughout.
  assert.ok(store.getPlayer(B), 'the other hero remains');
  b.conn.ws.close();
});

// ---------------------------------------------------------------------------
// The sponsored pipeline — no Stripe, then a stubbed Stripe
// ---------------------------------------------------------------------------

test('the pipeline without Stripe: public offer, review, approval, the author’s paid mark', async (t) => {
  const authorCred = makeCredential();
  const { handle, base } = await startTestServer({ authorCredIds: [b64uEncode(authorCred.credId)] });
  t.after(() => handle.close());
  await registerPlayer(base, authorCred, 'Author', 'lorekeeper');
  assert.deepEqual(handle.internals.stripeInfo(), { configured: false, priced: false, ready: false, priceCents: null });
  // The public door, and its refusals.
  const bad = await post(base, '/ads/submit', { name: 'Shop', contact: 'shop@example.com', text: 'See www.example.com' });
  assert.equal(bad.status, 400, 'links are refused at the public door too');
  const noMail = await post(base, '/ads/submit', { name: 'Shop', contact: 'carrier pigeon', text: 'Fine pies' });
  assert.equal(noMail.status, 400, 'a contact the link cannot reach is refused');
  const okRes = await post(base, '/ads/submit', { name: 'Pie Shop', contact: 'Pies@Example.com', text: 'Fresh pies at the green, Saturdays' });
  assert.equal(okRes.status, 201);
  const ad = handle.store.getAd(okRes.json.id);
  assert.equal(ad.status, 'pending_review');
  assert.equal(ad.player_id, 0, 'a visitor’s notice, not a hero’s');
  assert.equal(ad.contact, 'pies@example.com');
  // The console sees it in review, with its contact — and no Stripe.
  const login = await authorLogin(base, authorCred);
  assert.equal(login.status, 200);
  const list = await (await fetch(base + '/author/api/list', { headers: { Authorization: 'Bearer ' + login.token } })).json();
  assert.equal(list.review.length, 1);
  assert.equal(list.review[0].contact, 'pies@example.com');
  assert.equal(list.stripe.configured, false);
  // Approve: payment is requested; nothing posts; no link exists.
  assert.equal((await decide(base, login.token, ad.id, 'approve')).status, 200);
  let row = handle.store.getAd(ad.id);
  assert.equal(row.status, 'payment_requested');
  assert.equal(row.stripe_url, null);
  assert.equal(handle.store.liveAds(Date.now()).length, 0);
  // The author's mark posts it — for good, now (Daniel's ruling,
  // Dec 31, 2026): one payment, no expiry, and the notice carries
  // its author as a kept fact of its own.
  assert.equal((await decide(base, login.token, ad.id, 'paid')).status, 200);
  row = handle.store.getAd(ad.id);
  assert.equal(row.status, 'live');
  assert.ok(row.paid_at > 0);
  assert.equal(row.run_until, null, 'a live notice has no end date anymore');
  assert.equal(row.author, 'Pie Shop', 'the name it carries is its author');
  assert.equal(handle.store.liveAds().length, 1);
  // Rejection works from review, and from awaiting payment.
  const two = await post(base, '/ads/submit', { name: 'Two', contact: 'two@example.com', text: 'Second notice' });
  assert.equal((await decide(base, login.token, two.json.id, 'reject')).status, 200);
  assert.equal(handle.store.getAd(two.json.id).status, 'rejected');
  const three = await post(base, '/ads/submit', { name: 'Three', contact: 'three@example.com', text: 'Third notice' });
  await decide(base, login.token, three.json.id, 'approve');
  assert.equal((await decide(base, login.token, three.json.id, 'reject')).status, 200);
  assert.equal(handle.store.getAd(three.json.id).status, 'rejected');
  // A notice paid long ago is STILL on the board — perpetual is
  // the law now; nothing falls off for age.
  const old = handle.store.addAd(0, 'Old', 'old@example.com', 'Yesterday’s notice', Date.now() - 8 * 24 * 3600_000);
  handle.store.adPaid(old.id, Date.now() - 8 * 24 * 3600_000);
  assert.equal(handle.store.liveAds().some((x) => x.id === old.id), true, 'paid once, posted for good');
  assert.equal(handle.store.getAd(old.id).status, 'live');
});

// A stub Stripe whose webhook check does the genuine HMAC work —
// tampered payloads and wrong secrets really do fail it.
function stripeStub() {
  const calls = [];
  return {
    calls,
    checkout: {
      sessions: {
        create: async (params) => {
          calls.push(params);
          return { id: 'cs_test_123', url: 'https://checkout.stripe.com/c/pay/cs_test_123' };
        },
      },
    },
    webhooks: {
      constructEvent: (body, sigHeader, secret) => {
        const parts = {};
        for (const kv of String(sigHeader || '').split(',')) {
          const i = kv.indexOf('=');
          if (i > 0) parts[kv.slice(0, i)] = kv.slice(i + 1);
        }
        const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${body.toString()}`).digest('hex');
        if (!parts.v1 || parts.v1 !== expected) throw new Error('No signatures found matching the expected signature for payload.');
        return JSON.parse(body.toString());
      },
    },
  };
}
const signStripe = (payload, secret) => {
  const ts = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex');
  return `t=${ts},v1=${v1}`;
};
const WH_SECRET = 'whsec_test_local_only';

test('the pipeline with Stripe: approval mints the link; the webhook’s word posts the notice', async (t) => {
  const authorCred = makeCredential();
  const stub = stripeStub();
  const { handle, base } = await startTestServer({
    authorCredIds: [b64uEncode(authorCred.credId)],
    stripeClient: stub, stripeWebhookSecret: WH_SECRET, adPriceCents: 500,
  });
  t.after(() => handle.close());
  await registerPlayer(base, authorCred, 'Author', 'lorekeeper');
  assert.deepEqual(handle.internals.stripeInfo(), { configured: true, priced: true, ready: true, priceCents: 500 });
  const login = await authorLogin(base, authorCred);
  const sub = await post(base, '/ads/submit', { name: 'Pie Shop', contact: 'pies@example.com', text: 'Fresh pies at the green, Saturdays' });
  assert.equal(sub.status, 201);
  const adId = sub.json.id;
  // Approval mints a checkout session for this notice alone.
  const decided = await (await decide(base, login.token, adId, 'approve')).json();
  assert.equal(decided.ad.status, 'payment_requested');
  assert.equal(decided.ad.stripe_url, 'https://checkout.stripe.com/c/pay/cs_test_123', 'the console can hand the sponsor the link');
  const row = handle.store.getAd(adId);
  assert.equal(row.stripe_session, 'cs_test_123');
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].mode, 'payment');
  assert.equal(stub.calls[0].metadata.ad_id, String(adId), 'the session names its notice');
  assert.equal(stub.calls[0].line_items[0].price_data.unit_amount, 500, 'the price comes from configuration');
  assert.ok(stub.calls[0].success_url.startsWith('http://localhost'), 'returns land on the game’s own origin');
  // The webhook speaks: signature checked, payment believed, notice posted.
  const payload = JSON.stringify({
    id: 'evt_1', type: 'checkout.session.completed',
    data: { object: { id: 'cs_test_123', metadata: { ad_id: String(adId) } } },
  });
  const hook = (body, secret) => fetch(base + '/stripe/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signStripe(body, secret) },
    body,
  });
  assert.equal((await hook(payload, 'whsec_wrong_secret')).status, 400, 'a wrongly-signed word is refused');
  assert.equal(handle.store.getAd(adId).status, 'payment_requested', 'and nothing posted on it');
  assert.equal((await hook(payload, WH_SECRET)).status, 200);
  const paid = handle.store.getAd(adId);
  assert.equal(paid.status, 'live');
  assert.ok(paid.paid_at > 0);
  assert.equal(paid.run_until, null, 'perpetual: no end date is set');
  // A duplicate delivery changes nothing — webhooks repeat.
  assert.equal((await hook(payload, WH_SECRET)).status, 200);
  assert.equal(handle.store.getAd(adId).paid_at, paid.paid_at, 'idempotent: the payment moment is not rewritten by an echo');
  // A refund is logged, never an automatic unposting.
  const refund = JSON.stringify({ id: 'evt_2', type: 'charge.refunded', data: { object: { id: 'ch_1' } } });
  assert.equal((await hook(refund, WH_SECRET)).status, 200);
  assert.equal(handle.store.getAd(adId).status, 'live', 'the notice stays; refunds are the author’s judgment');
  // A session for a notice that never asked for payment posts nothing.
  const stray = JSON.stringify({
    id: 'evt_3', type: 'checkout.session.completed',
    data: { object: { id: 'cs_test_999', metadata: { ad_id: '99999' } } },
  });
  assert.equal((await hook(stray, WH_SECRET)).status, 200);
});

test('the webhook fails closed while Stripe is unconfigured', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const res = await fetch(base + '/stripe/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 503, 'unconfigured: refused plainly, no crash, no accept');
});

test('the sponsor page is served, and the landing page links it', async (t) => {
  const { handle, base } = await startTestServer();
  t.after(() => handle.close());
  const page = await fetch(base + '/sponsor');
  assert.equal(page.status, 200);
  const txt = await page.text();
  assert.ok(txt.includes('Sponsor a notice'));
  assert.ok(txt.includes('payment link'), 'the flow is stated on the page');
  const landing = await (await fetch(base + '/')).text();
  assert.ok(landing.includes('href="/sponsor"'), 'the gate links the sponsor page');
  assert.ok(landing.includes('no password, no API key'), 'the disclaimer explains the how: no other door');
  assert.ok(landing.includes('take two heroes') && landing.includes('two of them, standing together'), 'the disclaimer explains the how: two heroes — heroes, not "humans" (Daniel, Jan 1, 2027)');
  assert.ok(!landing.includes('distinct verified humans'), 'no surface claims distinct humans any more');
  assert.ok(landing.includes('Your passkey lives on this device'), 'the gate says the hero is bound to this device');
  assert.ok(txt.includes('devices, not people'), 'the sponsor page explains the counting before any money moves');
  assert.ok(!txt.includes('distinct verified humans'), 'the sponsor page makes no distinct-humans claim');
});

test('readership: distinct heroes per day, aggregate only, behind a private token', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  // A live notice with its token issued, as the paid paths issue it.
  const ad = handle.store.addAd(0, 'Counter', 'count@example.com', 'Counted words', Date.now());
  handle.store.adPaid(ad.id, Date.now());
  handle.store.setStatsToken(ad.id, 'test-token-abc123');
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Reader One');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Reader Two');
  // The board answers only at its post — stand both heroes there.
  const town = handle.internals.world.towns[0];
  for (const who of [a, b]) { who.p.x = town.board_x + 0.5; who.p.y = town.board_y + 1.5; }
  const open = async (who) => { who.conn.ws.send(JSON.stringify({ t: 'board' })); await sleep(250); };
  await open(a); await open(a); // the same hero twice in a day counts once
  assert.equal(handle.store.impressionsTotal(ad.id), 1, 'one hero, one count, however many opens');
  await open(b);
  assert.equal(handle.store.impressionsTotal(ad.id), 2, 'a second hero is a second reader');
  const rows = handle.store.impressionsFor(ad.id);
  assert.equal(rows.length, 1, 'one aggregate row for the day');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['day', 'humans'], 'the kept record is a day and a number — nothing about who');
  // The stats page: the sponsor's own counts, and nothing else.
  const page = await fetch(base + '/ads/stats/test-token-abc123');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('Counted words'), 'the page names the notice');
  assert.ok(html.includes('once per device, per day'), 'the stats page tells the sponsor the count is per device');
  assert.ok(html.includes('counts as two readers'), 'the stats page spells out the phone-and-laptop case');
  assert.ok(!html.includes('distinct verified humans'), 'the stats page makes no distinct-humans claim');
  assert.ok(html.includes('2'), 'the page shows the count');
  assert.ok(!html.includes('Reader One') && !html.includes('Reader Two'), 'no reader is ever named');
  assert.equal((await fetch(base + '/ads/stats/nope-not-a-token')).status, 404, 'a wrong token opens nothing');
  a.conn.ws.close(); b.conn.ws.close();
});

test('the board in two chambers: sponsored complete and newest-first on top, the news capped below', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ authorName: 'Board Author' });
  t.after(() => handle.close());
  // Three sponsors go live at staggered times.
  const mk = (text, at) => {
    const row = handle.store.addAd(0, 'Sponsor', null, text, at);
    handle.store.adPaid(row.id, at);
  };
  mk('First up', 1_700_000_000_000);
  mk('Second up', 1_700_000_001_000);
  mk('Third up', 1_700_000_002_000);
  // A flood of Vale news — fifteen falls, more than the board holds.
  for (let i = 1; i <= 15; i++) handle.internals.addWorldNotice(`Notice number ${i} — someone fell.`);
  const h = await joinPlayer(handle, base, wsBase, makeCredential(), 'Board Reader');
  const town = handle.internals.world.towns[0];
  h.p.x = town.board_x + 0.5; h.p.y = town.board_y + 1.5;
  h.conn.ws.send(JSON.stringify({ t: 'board' }));
  await waitFor(() => h.conn.msgs.some((m) => m.t === 'board'), 4000, 'the board answers');
  const b = h.conn.msgs.filter((m) => m.t === 'board').pop();
  assert.deepEqual(b.ads.map((a) => a.text), ['Third up', 'Second up', 'First up'], 'sponsored: all of them, newest first — the newest sponsor holds the top');
  assert.equal(b.news.length, 12, 'the news is capped at twelve, however hard the day');
  assert.equal(b.news[0], 'Notice number 15 — someone fell.', 'the news runs newest first');
  assert.equal(b.news[11], 'Notice number 4 — someone fell.', 'the cap keeps the most recent');
  assert.equal(b.newsCap, 12, 'the board says its cap plainly');
});

test('start over and delete, encumbered: the sweep holds, and a sponsored notice survives its hero', async (t) => {
  // Daniel's own report (Dec 31, 2026): Start over failed on his real
  // hero — the one carrying a live sponsored post, a fallen bundle,
  // overflow and a Tending pour, a plot and plantings. This matrix
  // is that hero, twice: once through each door. The law: a hero's
  // fate never holds a sponsored notice hostage, and a perpetual
  // notice never vanishes because its sponsor's hero went away.
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const store = handle.store;
  const now = Date.now();
  const vale = handle.internals.world.towns[0];
  let salt = 0;

  async function encumber(name) {
    salt += 7;
    const h = await joinPlayer(handle, base, wsBase, makeCredential(), name, 'gardener');
    const id = h.playerId;
    const plot = store.allPlots().find((q) => !store.homesteadByPlot(q.plot_id));
    store.claimPlot(plot.plot_id, id);
    const pl1 = store.addPlanting(plot.plot_id, plot.x, plot.y, 'garden', now);
    store.setPlantingGarden(pl1.id, { planterId: id, homeTownId: vale.id, growthMs: 1e5, anchorAt: now, waterUntil: now + 1e5, lastYieldAt: 0 });
    const pl2 = store.addPlanting(-1, 30 + salt, 30, 'sapling', now);
    store.setPlantingGarden(pl2.id, { planterId: id, homeTownId: vale.id, growthMs: 1e5, anchorAt: now, waterUntil: now + 1e5, lastYieldAt: 0 });
    store.addStack(id, 'berries', 3);
    store.setSeen(id, vale.id, Buffer.alloc(64, 1));
    store.chestLedgerAdd(vale.id, id, name, 'berries', 1, 'gave', now);
    store.db.prepare('UPDATE players SET overflow = 42 WHERE id = ?').run(id);
    store.addTending(vale.id, 42);
    store.chestLedgerAdd(vale.id, id, name, 'tending', 42, 'gave', now);
    store.addBundle(id, name, 70 + salt, 70, { berries: 2 }, now);
    const ad = store.addAd(id, name, null, 'Go Test!', now);
    store.adPaid(ad.id, now);
    store.bumpImpression(ad.id, '2026-12-31');
    return { ...h, adId: ad.id };
  }

  // -- Start over -------------------------------------------------
  {
    const h = await encumber('Encumbered Restart');
    h.conn.ws.send(JSON.stringify({ t: 'restart' }));
    await waitFor(() => h.conn.msgs.some((m) => m.t === 'restarted'), 4000, 'the restart answers');
    await waitFor(() => !store.getPlayer(h.playerId), 4000, 'the hero is swept');
    const ad = store.getAd(h.adId);
    assert.ok(ad && ad.status === 'live', 'the sponsored notice survives the restart, still live');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM ad_impressions WHERE ad_id = ?').get(h.adId).n, 1, 'its reader counts survive with it');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM bundles WHERE owner_id = ?').get(h.playerId).n, 0, 'the fallen bundle is swept');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM plantings WHERE planter_id = ?').get(h.playerId).n, 0, 'the planter’s mark is swept');
    assert.ok(store.getCredential(h.credId), 'the passkey survives a start over');
  }
  // -- Delete ------------------------------------------------------
  {
    const h = await encumber('Encumbered Delete');
    h.conn.ws.send(JSON.stringify({ t: 'delhero' }));
    await waitFor(() => h.conn.msgs.some((m) => m.t === 'deleted'), 4000, 'the delete answers');
    await waitFor(() => !store.getPlayer(h.playerId), 4000, 'the hero is swept');
    const ad = store.getAd(h.adId);
    assert.ok(ad && ad.status === 'live', 'the sponsored notice survives the delete, still live');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM ad_impressions WHERE ad_id = ?').get(h.adId).n, 1, 'its reader counts survive with it');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM bundles WHERE owner_id = ?').get(h.playerId).n, 0, 'the fallen bundle is swept');
    assert.ok(!store.getCredential(h.credId), 'the passkey goes with a delete');
  }
  // The town's Tending — the town's own record — outlives both heroes.
  assert.ok(store.db.prepare('SELECT tending FROM towns WHERE id = ?').get(vale.id).tending >= 84, 'the Tending stays with the town');
});

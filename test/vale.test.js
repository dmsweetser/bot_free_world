'use strict';
// The Vale's place-systems: homesteads (one per soul), wall-clock
// plant growth, neighborly watering, orchard fruit, the village
// project, and the sponsored notice board with its author console.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, buildAssertion, post, registerPlayer, enterPlayer,
  tryConnect, waitFor, startTestServer,
} = require('./helper');
const { b64uDecode, b64uEncode } = require('../lib/b64u');
const { PLOT_ANCHORS } = require('../server');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));
const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const plotCenter = (i) => ({ x: PLOT_ANCHORS[i][0] + 2, y: PLOT_ANCHORS[i][1] + 1 });

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'wayfarer') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}
const latestState = (conn) => [...conn.msgs].reverse().find((m) => m.t === 's');

// Stand the player in gather range of a forage node of `type`, with
// every other source in the Vale put to rest, so Use can only mean
// this one. Returns the node.
function standAtNode(handle, p, type) {
  const node = handle.internals.forageNodes.find((n) => n.type === type);
  assert.ok(node, 'a forage node of type ' + type + ' exists');
  for (const k of handle.internals.forageReady.keys()) {
    handle.internals.forageReady.set(k, Date.now() + 3_600_000);
  }
  handle.internals.forageReady.set(node.y * 8192 + node.x, 0); // this one is ready (integer tile key, perf round 2)
  const { tileAt } = handle.internals;
  const FLOOR_TILES = ['.', 'd', 'f', 'h', '=', 'S', 'p', 'w'];
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    const x = node.x + dx, y = node.y + dy;
    if (FLOOR_TILES.includes(tileAt(x, y))) { Object.assign(p, { x: x + 0.5, y: y + 0.5 }); return node; }
  }
  throw new Error('no floor beside the ' + type + ' node');
}

// Gather one lot of seeds of `type` on the real path: walk (well,
// stand) at a wild source and use your hands.
async function forageOnce(handle, conn, p, type) {
  standAtNode(handle, p, type);
  await sleep(300); // act cooldown
  // Berries are a pouch good, not a seed-pouch kind (item 31).
  const count = () => type === 'berries'
    ? handle.store.stackCount(p.id, 'berries')
    : handle.store.seedsOf(p.id)[type];
  const before = count();
  act(conn);
  await waitFor(() => count() > before);
}

test('homesteads: one plot per player, and an owned plot cannot be taken', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ada');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Ben');
  // Ada claims plot 0 by standing on it and using her hands.
  Object.assign(a.p, plotCenter(0));
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id)?.plot_id === 0);
  // Ada tries for a second plot: refused — one home per soul.
  Object.assign(a.p, plotCenter(1));
  await sleep(300); // act cooldown
  act(a.conn);
  await sleep(300);
  assert.equal(handle.store.homesteadByOwner(a.p.id).plot_id, 0);
  assert.equal(handle.store.homesteadByPlot(1), null);
  // Ben tries to take Ada's plot: it stays hers.
  Object.assign(b.p, plotCenter(0));
  act(b.conn);
  await sleep(300);
  assert.equal(handle.store.homesteadByPlot(0).owner_id, a.p.id);
  assert.equal(handle.store.homesteadByOwner(b.p.id), null);
  a.conn.ws.close(); b.conn.ws.close();
});

test('plants grow on wall-clock timestamps: seed → sprout → grown → harvest', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ growMs: 60 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Gardener');
  Object.assign(a.p, plotCenter(2));
  act(a.conn); // claim
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  // Fruit is found, not given: gather berries at a berry bush first.
  await forageOnce(handle, a.conn, a.p, 'berries');
  Object.assign(a.p, plotCenter(2));
  await sleep(300);
  const fruitBefore = handle.store.stackCount(a.p.id, 'berries');
  // The garden sheet is where planting is chosen (item 27): a berry
  // plants a berry row, for a berry carries its seeds (item 31).
  send(a.conn, { t: 'gplant', i: 7, seed: 'berries' }); // the square underfoot (plotCenter)
  await waitFor(() => handle.store.plantingsByPlot(2).length === 1);
  const planting = handle.store.plantingsByPlot(2)[0];
  assert.equal(planting.type, 'garden');
  assert.equal(handle.store.stackCount(a.p.id, 'berries'), fruitBefore - 1, 'planting spent exactly one found berry');
  // Stage comes from the stored timestamp, not from play time.
  assert.equal(handle.internals.stageOf(planting, Date.now()), 0);
  assert.equal(handle.internals.stageOf(planting, planting.planted_at + 70), 1);
  assert.equal(handle.internals.stageOf(planting, planting.planted_at + 130), 2);
  // …and the live state agrees once real time passes.
  await waitFor(() => {
    const s = latestState(a.conn);
    const h = s?.hs.find((row) => row[0] === 2);
    return h && h[3].length === 1 && h[3][0][3] === 2;
  });
  // Harvest (item 71): the planting is GATHERED, never felled —
  // its produce lands, the bush stands, and no golden acorns or
  // felling-standing come of it. The yield is due by the store's
  // clock (last_yield_at long past), as the other gather tests stage it.
  handle.store.db.prepare('UPDATE plantings SET last_yield_at = ? WHERE id = ?')
    .run(Date.now() - 9 * 3600_000, planting.id);
  await sleep(300);
  const berriesBefore = handle.store.stackCount(a.p.id, 'berries');
  const herbsBefore = handle.store.stackCount(a.p.id, 'herbs');
  act(a.conn);
  await waitFor(() => handle.store.stackCount(a.p.id, 'berries') > berriesBefore
    || handle.store.stackCount(a.p.id, 'herbs') > herbsBefore);
  assert.equal(handle.store.plantingsByPlot(2).length, 1, 'the bush stands after its harvest');
  const row = handle.store.getPlayer(a.p.id);
  assert.equal(row.acorns, 0, 'no golden acorns from gathering a bush — they come from trees and caches');
  assert.ok(row.renown >= 10 && row.renown < 25, `planting standing (10) only — gathering pays produce, not standing, got ${row.renown}`);
  a.conn.ws.close();
});

test('watering a neighbor’s plant is a kindness the Vale remembers', async (t) => {
  // The garden law: a plant grows only while it has water. The seed
  // goes into damp soil (a short first drink); a hand-watering is a
  // deep drink of waterSpanMs. Growth gathers while the drink
  // lasts, pauses when it runs out, and resumes at the next can.
  const { handle, base, wsBase } = await startTestServer({ growMs: 3_600_000, plantWaterMs: 1000, waterSpanMs: 5000 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Planter');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Neighbor');
  Object.assign(a.p, plotCenter(3));
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  // An acorn from beneath a great oak is the sapling's seed.
  await forageOnce(handle, a.conn, a.p, 'sapling');
  Object.assign(a.p, plotCenter(3));
  await sleep(300);
  send(a.conn, { t: 'gplant', i: 7, seed: 'sapling' }); // planting is chosen in the garden sheet (item 27); the square underfoot
  await waitFor(() => handle.store.plantingsByPlot(3).length === 1);
  const fresh = handle.store.allPlantings()[0];
  // The damp soil's drink is short, and when it is gone the growth
  // simply stops — paused, not punished.
  assert.ok(fresh.water_until - fresh.planted_at <= 1000, 'a fresh planting starts with damp soil only');
  assert.equal(
    handle.internals.effGrowthOf(fresh, fresh.water_until + 60_000),
    handle.internals.effGrowthOf(fresh, fresh.water_until),
    'a dry plant gathers no more growth'
  );
  // Ben steps onto Ada's plant and waters it: a deep drink lands.
  Object.assign(b.p, { x: a.p.x, y: a.p.y });
  act(b.conn);
  await waitFor(() => handle.store.allPlantings()[0].water_until > Date.now() + 4000);
  const watered = handle.store.allPlantings()[0];
  assert.ok(watered.water_until - Date.now() <= 5000, 'one hand-watering is one deep drink, no more');
  assert.ok(
    handle.internals.effGrowthOf(watered, Date.now() + 4000) > handle.internals.effGrowthOf(watered, Date.now()),
    'growth resumes under the new drink'
  );
  assert.ok(handle.store.getPlayer(b.p.id).renown >= 8, 'watering a neighbor earns standing');
  a.conn.ws.close(); b.conn.ws.close();
});

test('orchard fruit: a ripe tree offers its gather, and the deed — not lingering — takes it (item 64)', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ ripenMs: 0 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Picker');
  const { tileAt } = handle.internals;
  const W = handle.internals.world;
  // Stand beside an orchard tree; its ripe acorn is gathered.
  let spot = null;
  outer: for (let y = 0; y < W.h; y++) for (let x = 0; x < W.w; x++) {
    if (tileAt(x, y) !== 'o') continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (['.', 'd', 'f', 'h', 'p'].includes(tileAt(x + dx, y + dy))) { spot = { x: x + dx, y: y + dy }; break outer; }
    }
  }
  assert.ok(spot, 'found a place to stand by the orchard');
  Object.assign(a.p, spot);
  // Item 64: lingering grants nothing — the fruit is taken by
  // the deed, not by standing near. (The old silent auto-pickup
  // is what Daniel named: fruit you could see but never take.)
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(handle.store.getPlayer(a.p.id).acorns, 0, 'no acorn arrives for merely standing by');
  // The offer names the gather; Use takes it.
  await waitFor(() => {
    const s = [...a.conn.msgs].reverse().find((m) => m.t === 's' && m.me && m.me.prompt);
    return s && s.me.prompt[0] === 'orchard';
  });
  a.conn.ws.send(JSON.stringify({ t: 'act' }));
  await waitFor(() => handle.store.getPlayer(a.p.id).acorns >= 1);
  a.conn.ws.close();
});

test('the raising is retired: the rebuilt Vale has no barn site and no pile, and the project never advances', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ projectGoal: 2 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Builder');
  const { project } = handle.internals;
  // The rebuilt Vale's grammar has no barn site and no material
  // pile in it — the raising's ground went with the old country.
  // The record persists (its plaque still names the builders in the
  // store), but nothing in the world advances it any more.
  const str = handle.internals.terrain.str;
  assert.equal(str.includes('N'), false, 'no barn site stands in the rebuilt Vale');
  assert.equal(str.includes('M'), false, 'no material pile stands in the rebuilt Vale');
  assert.equal(project().progress, 0, 'no bundle was laid — the project no longer advances');
  assert.equal(project().done_at, null);
  a.conn.ws.close();
});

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

test('notice board: the pipeline — review, then payment, and only then the board', async (t) => {
  const authorCred = makeCredential();
  // The author's credential ID is server config (.env in production).
  const { handle, base, wsBase } = await startTestServer({ authorCredIds: [b64uEncode(authorCred.credId)] });
  t.after(() => handle.close());
  await registerPlayer(base, authorCred, 'Author', 'lorekeeper');
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Sponsor');
  // Submit a notice from the world.
  a.conn.ws.send(JSON.stringify({ t: 'ad', text: 'Fresh pies at the green, Saturdays' }));
  await waitFor(() => handle.store.pendingAds().length === 1);
  const ad = handle.store.pendingAds()[0];
  assert.equal(ad.status, 'pending_review');
  assert.equal(ad.player_name, 'Sponsor');
  // Links are refused outright — text only on this board.
  a.conn.ws.send(JSON.stringify({ t: 'ad', text: 'Come see www.example.com today' }));
  await sleep(300);
  assert.equal(handle.store.pendingAds().length, 1);
  // The board shows nothing while the notice awaits review.
  const town = handle.internals.world.towns[0];
  Object.assign(a.p, { x: town.board_x - 1, y: town.board_y }); // beside the board at the green
  a.conn.ws.send(JSON.stringify({ t: 'board' }));
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'board'));
  const before = [...a.conn.msgs].reverse().find((m) => m.t === 'board');
  assert.equal(before.ads.length, 0);
  // Author approves through the console API — that asks for payment;
  // it does not post the notice.
  const login = await authorLogin(base, authorCred);
  assert.equal(login.status, 200);
  const decided = await post(base, '/author/api/decide', { id: ad.id, action: 'approve' });
  assert.equal(decided.status, 401, 'decide without a token is refused');
  const decideAs = (action) => fetch(base + '/author/api/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token },
    body: JSON.stringify({ id: ad.id, action }),
  });
  assert.equal((await decideAs('approve')).status, 200);
  const approvedAd = handle.store.getAd(ad.id);
  assert.equal(approvedAd.status, 'payment_requested', 'approval asks for payment — nothing posts yet');
  assert.equal(approvedAd.run_until, null);
  a.conn.ws.send(JSON.stringify({ t: 'board' }));
  await sleep(300);
  const mid = [...a.conn.msgs].reverse().find((m) => m.t === 'board');
  assert.equal(mid.ads.length, 0, 'an approved-but-unpaid notice is not on the board');
  // The author's mark that payment landed posts it, for good…
  assert.equal((await decideAs('paid')).status, 200);
  const decidedAd = handle.store.getAd(ad.id);
  assert.equal(decidedAd.status, 'live');
  assert.ok(decidedAd.paid_at > 0, 'the payment moment is on record');
  assert.equal(decidedAd.run_until, null, 'paid notices run for good — no end date (Dec 31, 2026 ruling)');
  // …and only now does the board show it, labeled with the sponsor.
  a.conn.ws.send(JSON.stringify({ t: 'board' }));
  await waitFor(() => {
    const b = [...a.conn.msgs].reverse().find((m) => m.t === 'board');
    return b && b.ads.length === 1;
  });
  const after = [...a.conn.msgs].reverse().find((m) => m.t === 'board');
  assert.equal(after.ads[0].text, 'Fresh pies at the green, Saturdays');
  assert.equal(after.ads[0].by, 'Sponsor');
  a.conn.ws.close();
});

test('nothing grows from nothing: an empty pouch cannot plant', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Emptyhand');
  Object.assign(a.p, plotCenter(4));
  act(a.conn); // claim
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  await sleep(300);
  act(a.conn); // Use on a free square opens the garden sheet (item 27)
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'garden'));
  const view = [...a.conn.msgs].reverse().find((m) => m.t === 'garden');
  assert.equal(view.own, true);
  assert.deepEqual(view.seeds, { sapling: 0, garden: 0, flowers: 0, berries: 0 },
    'the chooser counts an empty pouch truthfully — every kind at none');
  // …and even naming a kind he does not hold plants nothing.
  send(a.conn, { t: 'gplant', i: 0, seed: 'flowers' });
  await sleep(400);
  assert.equal(handle.store.plantingsByPlot(4).length, 0, 'no planting appeared from nothing');
  assert.deepEqual(handle.store.seedsOf(a.p.id), { sapling: 0, garden: 0, flowers: 0 });
  a.conn.ws.close();
});

test('forage: a gathered source rests for its gatherer, then bears for them again', async (t) => {
  const regrow = { berries: 500, flowers: 500, sapling: 500, arrow: 500 };
  const { handle, base, wsBase } = await startTestServer({ forageRegrowMs: regrow });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Forager');
  const node = standAtNode(handle, a.p, 'berries');
  await sleep(300);
  act(a.conn); // gather — a bush gives berries (item 31)
  await waitFor(() => handle.store.stackCount(a.p.id, 'berries') >= 1);
  const afterFirst = handle.store.stackCount(a.p.id, 'berries');
  a.p.actCdUntil = 0;
  act(a.conn); // the bush rests for these hands now — nothing more to take
  await sleep(250);
  assert.equal(handle.store.stackCount(a.p.id, 'berries'), afterFirst, 'a resting source gives its gatherer nothing');
  // The regrow window passes; the same hands may gather again.
  // (That the rest is personal — another hero is served at once —
  // is proven in the spawn-model test.)
  await sleep(700);
  a.p.actCdUntil = 0;
  act(a.conn);
  await waitFor(() => handle.store.stackCount(a.p.id, 'berries') > afterFirst);
  a.conn.ws.close();
});

test('loot: the cave troll always drops seeds for whoever fells it', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Trollbane', 'warden');
  const troll = handle.internals.monsters.find((m) => m.kind === 3);
  assert.ok(troll, 'a cave troll haunts the Vale');
  troll.x = a.p.x + 1; troll.y = a.p.y; troll.hp = 1;
  troll.moveCdUntil = Date.now() + 100_000;
  troll.biteCdUntil = Date.now() + 100_000;
  a.p.face = { x: 1, y: 0 };
  a.conn.ws.send(JSON.stringify({ t: 'hit' }));
  await waitFor(() => {
    const s = handle.store.seedsOf(a.p.id);
    return s.sapling + s.garden + s.flowers >= 2;
  });
  a.conn.ws.close();
});

test('the seed pouch persists across visits', async (t) => {
  const { handle, base, wsBase } = await startTestServer();
  t.after(() => handle.close());
  const cred = makeCredential();
  const a = await joinPlayer(handle, base, wsBase, cred, 'Keeper');
  await forageOnce(handle, a.conn, a.p, 'flowers');
  const kept = handle.store.seedsOf(a.p.id).flowers;
  assert.ok(kept >= 1);
  a.conn.ws.close();
  await waitFor(() => handle.internals.players.size === 0);
  // Return on a fresh ticket, as a returning player does.
  const ticket = await enterPlayer(base, cred);
  const conn2 = await tryConnect(wsBase, ticket);
  assert.equal(conn2.opened, true);
  await waitFor(() => {
    const s = [...conn2.msgs].reverse().find((m) => m.t === 's');
    return s && s.me.sd[2] === kept; // sd = [sapling, garden, flowers]
  });
  conn2.ws.close();
});

test('author console: a player’s passkey is not the author’s', async (t) => {
  const authorCred = makeCredential();
  const playerCred = makeCredential();
  const { handle, base } = await startTestServer({ authorCredIds: [b64uEncode(authorCred.credId)] });
  t.after(() => handle.close());
  await registerPlayer(base, authorCred, 'Author', 'lorekeeper');
  await registerPlayer(base, playerCred, 'Player', 'wayfarer');
  // The player's own valid passkey, presented to the author gate: 403.
  const asPlayer = await authorLogin(base, playerCred);
  assert.equal(asPlayer.status, 403);
  // The author's passkey: a token, and the list endpoint answers.
  const asAuthor = await authorLogin(base, authorCred);
  assert.equal(asAuthor.status, 200);
  assert.ok(asAuthor.token);
  const noToken = await fetch(base + '/author/api/list');
  assert.equal(noToken.status, 401);
  const list = await fetch(base + '/author/api/list', { headers: { Authorization: 'Bearer ' + asAuthor.token } });
  assert.equal(list.status, 200);
  const body = await list.json();
  assert.ok(Array.isArray(body.review), 'the review queue is its own list now');
  assert.ok(Array.isArray(body.requested), 'the awaiting-payment queue is its own list');
  assert.ok(Array.isArray(body.ads));
  assert.equal(body.stripe.configured, false, 'no Stripe in the test world — the console must say so');
  // The console page itself is served (it is not part of the game client).
  const page = await fetch(base + '/author');
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Author console'));
});

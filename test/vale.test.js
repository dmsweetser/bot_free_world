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
  handle.internals.forageReady.set(node.x + ',' + node.y, 0); // this one is ready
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
  const before = handle.store.seedsOf(p.id)[type];
  act(conn);
  await waitFor(() => handle.store.seedsOf(p.id)[type] > before);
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
  // Seeds are found, not given: gather garden seeds at a berry bush first.
  await forageOnce(handle, a.conn, a.p, 'garden');
  Object.assign(a.p, plotCenter(2));
  await sleep(300);
  a.conn.ws.send(JSON.stringify({ t: 'seed', pt: 'garden' }));
  const seedsBefore = handle.store.seedsOf(a.p.id).garden;
  act(a.conn); // plant a garden row on the tile underfoot — spends the seed
  await waitFor(() => handle.store.plantingsByPlot(2).length === 1);
  const planting = handle.store.plantingsByPlot(2)[0];
  assert.equal(planting.type, 'garden');
  assert.equal(handle.store.seedsOf(a.p.id).garden, seedsBefore - 1, 'planting spent exactly one found seed');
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
  // Harvest: the planting is gathered, acorns and standing land.
  await sleep(300);
  act(a.conn);
  await waitFor(() => handle.store.plantingsByPlot(2).length === 0);
  const row = handle.store.getPlayer(a.p.id);
  assert.equal(row.acorns, 4); // a garden row yields four golden acorns
  assert.ok(row.renown >= 25, `planting (10) + harvest (15) standing, got ${row.renown}`);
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
  act(a.conn); // plant a sapling (default seed) underfoot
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

test('orchard fruit: acorns come only from ripe orchard trees', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ ripenMs: 0 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Picker');
  const { tileAt } = handle.internals;
  // Stand beside an orchard tree; its ripe acorn is gathered.
  let spot = null;
  outer: for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    if (tileAt(x, y) !== 'o') continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (['.', 'd', 'f', 'h', 'p'].includes(tileAt(x + dx, y + dy))) { spot = { x: x + dx, y: y + dy }; break outer; }
    }
  }
  assert.ok(spot, 'found a place to stand by the orchard');
  Object.assign(a.p, spot);
  await waitFor(() => handle.store.getPlayer(a.p.id).acorns >= 1);
  a.conn.ws.close();
});

test('the raising is retired: the pile is scenery, and no bundle is carried', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ projectGoal: 2 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Builder');
  const { tileAt, project } = handle.internals;
  assert.equal(tileAt(33, 24), 'N'); // the barn site, as it ever was
  // Beside the material pile, Use now only tells the pile's story —
  // the Vale's communal heart moved to the chest on the green.
  // (Rest every forage source first, so no gather prompt can pre-empt it.)
  for (const k of handle.internals.forageReady.keys()) {
    handle.internals.forageReady.set(k, Date.now() + 3_600_000);
  }
  Object.assign(a.p, { x: 31, y: 25 }); a.p.face = { x: 1, y: 0 };
  const notesBefore = a.conn.msgs.filter((m) => m.t === 'note').length;
  act(a.conn);
  await waitFor(() => a.conn.msgs.filter((m) => m.t === 'note').length > notesBefore
    && a.conn.msgs.some((m) => m.t === 'note' && /material pile|chest/i.test(m.text)));
  assert.equal(project().progress, 0, 'no bundle was laid — the project no longer advances');
  assert.equal(project().done_at, null);
  assert.equal(tileAt(33, 24), 'N', 'the barn site is unchanged');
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
  Object.assign(a.p, { x: 29, y: 27 }); // beside the board at the green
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
  // The author's mark that payment landed posts it, for 7 days…
  assert.equal((await decideAs('paid')).status, 200);
  const decidedAd = handle.store.getAd(ad.id);
  assert.equal(decidedAd.status, 'live');
  assert.ok(decidedAd.paid_at > 0, 'the payment moment is on record');
  assert.ok(decidedAd.run_until > Date.now(), 'paid notices get a 7-day run window');
  assert.ok(decidedAd.run_until <= Date.now() + 7 * 24 * 3600_000 + 5000);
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
  act(a.conn); // try to plant with an empty pouch
  await sleep(400);
  assert.equal(handle.store.plantingsByPlot(4).length, 0, 'no planting appeared from nothing');
  assert.deepEqual(handle.store.seedsOf(a.p.id), { sapling: 0, garden: 0, flowers: 0 });
  // …and the prompt itself says what is needed and where it grows.
  await waitFor(() => {
    const s = latestState(a.conn);
    return s?.me.prompt && /needs an acorn/.test(s.me.prompt[1]);
  });
  a.conn.ws.close();
});

test('forage: a gathered source rests, then regrows on wall-clock time', async (t) => {
  const regrow = { garden: 500, flowers: 500, sapling: 500 };
  const { handle, base, wsBase } = await startTestServer({ forageRegrowMs: regrow });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Forager');
  const node = standAtNode(handle, a.p, 'garden');
  await sleep(300);
  act(a.conn); // gather
  await waitFor(() => handle.store.seedsOf(a.p.id).garden >= 1);
  const afterFirst = handle.store.seedsOf(a.p.id).garden;
  await sleep(300);
  act(a.conn); // the bush is bare now — nothing more to take
  await sleep(400);
  assert.equal(handle.store.seedsOf(a.p.id).garden, afterFirst, 'a resting source gives nothing');
  // Wall-clock passes; the bush bears again.
  await waitFor(() => (handle.internals.forageReady.get(node.x + ',' + node.y) ?? Infinity) <= Date.now(), 3000);
  await sleep(300);
  act(a.conn);
  await waitFor(() => handle.store.seedsOf(a.p.id).garden > afterFirst);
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

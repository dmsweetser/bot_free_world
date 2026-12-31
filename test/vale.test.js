'use strict';
// The Vale's place-systems: homesteads (one per soul), wall-clock
// plant growth, neighborly watering, orchard fruit, the village
// project, and the sponsored notice board with its author console.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, buildAssertion, post, registerPlayer,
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
  const { handle, base, wsBase } = await startTestServer({ growMs: 60, waterCooldownMs: 0 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Gardener');
  Object.assign(a.p, plotCenter(2));
  act(a.conn); // claim
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  await sleep(300);
  a.conn.ws.send(JSON.stringify({ t: 'seed', pt: 'garden' }));
  act(a.conn); // plant a garden row on the tile underfoot
  await waitFor(() => handle.store.plantingsByPlot(2).length === 1);
  const planting = handle.store.plantingsByPlot(2)[0];
  assert.equal(planting.type, 'garden');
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
  const { handle, base, wsBase } = await startTestServer({ growMs: 3_600_000, waterCooldownMs: 0, waterBonusMs: 5000 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Planter');
  const b = await joinPlayer(handle, base, wsBase, makeCredential(), 'Neighbor');
  Object.assign(a.p, plotCenter(3));
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  await sleep(300);
  act(a.conn); // plant a sapling (default seed) underfoot
  await waitFor(() => handle.store.plantingsByPlot(3).length === 1);
  // Ben steps onto Ada's plant and waters it.
  Object.assign(b.p, { x: a.p.x, y: a.p.y });
  act(b.conn);
  await waitFor(() => handle.store.allPlantings()[0].water_bonus_ms > 0);
  assert.equal(handle.store.allPlantings()[0].water_bonus_ms, 5000);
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

test('village project: carry bundles from pile to site until the barn stands', async (t) => {
  const { handle, base, wsBase } = await startTestServer({ projectGoal: 2 });
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Builder');
  const { tileAt, project } = handle.internals;
  assert.equal(tileAt(33, 24), 'N'); // the barn site, unbuilt
  for (let trip = 1; trip <= 2; trip++) {
    Object.assign(a.p, { x: 31, y: 25 }); a.p.face = { x: 1, y: 0 }; // beside the pile, facing it
    act(a.conn);
    await waitFor(() => a.p.carry === true);
    await sleep(300);
    Object.assign(a.p, { x: 32, y: 24 }); a.p.face = { x: 1, y: 0 }; // beside the site, facing it
    act(a.conn);
    await waitFor(() => project().progress === trip);
    await sleep(300);
  }
  assert.ok(project().done_at, 'the barn is finished');
  assert.equal(tileAt(33, 24), 'n'); // …and the world visibly changed
  const contributors = handle.store.contributors(project().id);
  assert.equal(contributors.length, 1);
  assert.equal(contributors[0].trips, 2);
  assert.ok(handle.store.getPlayer(a.p.id).renown >= 20, 'two trips of standing');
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

test('notice board: submissions start pending, never display until the author approves', async (t) => {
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
  assert.equal(ad.status, 'pending');
  assert.equal(ad.player_name, 'Sponsor');
  // Links are refused outright — text only on this board.
  a.conn.ws.send(JSON.stringify({ t: 'ad', text: 'Come see www.example.com today' }));
  await sleep(300);
  assert.equal(handle.store.pendingAds().length, 1);
  // The board shows nothing while the notice is pending.
  Object.assign(a.p, { x: 29, y: 27 }); // beside the board at the green
  a.conn.ws.send(JSON.stringify({ t: 'board' }));
  await waitFor(() => a.conn.msgs.some((m) => m.t === 'board'));
  const before = [...a.conn.msgs].reverse().find((m) => m.t === 'board');
  assert.equal(before.ads.length, 0);
  // Author approves through the console API…
  const login = await authorLogin(base, authorCred);
  assert.equal(login.status, 200);
  const decided = await post(base, '/author/api/decide', { id: ad.id, action: 'approve' });
  assert.equal(decided.status, 401, 'decide without a token is refused');
  const okRes = await fetch(base + '/author/api/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + login.token },
    body: JSON.stringify({ id: ad.id, action: 'approve' }),
  });
  assert.equal(okRes.status, 200);
  const decidedAd = handle.store.getAd(ad.id);
  assert.equal(decidedAd.status, 'approved');
  assert.ok(decidedAd.run_until > Date.now(), 'approved ads get a 7-day run window');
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
  assert.ok(Array.isArray(body.pending));
  // The console page itself is served (it is not part of the game client).
  const page = await fetch(base + '/author');
  assert.equal(page.status, 200);
  assert.ok((await page.text()).includes('Author console'));
});

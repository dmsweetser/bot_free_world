'use strict';
// Item 48, stage A (Daniel, Jan 1, 2027): varieties and terroir.
// A planting is dealt a variety from its own ground's subset —
// name x palette, into the hundreds — the berry bench is
// blueberries by name, the Wild Lowbush grows only in open
// country, and no town holds them all.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeCredential, post, registerPlayer, tryConnect, waitFor, startTestServer,
} = require('./helper');
const { PLOT_ANCHORS } = require('../server');

const send = (conn, obj) => conn.ws.send(JSON.stringify(obj));
const act = (conn) => conn.ws.send(JSON.stringify({ t: 'act' }));

async function joinPlayer(handle, base, wsBase, cred, name, cls = 'gardener') {
  const { ticket } = await registerPlayer(base, cred, name, cls);
  const conn = await tryConnect(wsBase, ticket);
  assert.equal(conn.opened, true);
  await waitFor(() => [...handle.internals.players.values()].some((p) => p.name === name));
  const p = [...handle.internals.players.values()].find((q) => q.name === name);
  return { conn, p };
}

test('the bench: hundreds of sorts, blueberries by name, terroir deals subsets', async (t) => {
  const { handle } = await startTestServer({});
  t.after(() => handle.close());
  const I = handle.internals;
  assert.equal(I.varietyCount('garden'), 60, 'twelve blueberry names across five palettes');
  assert.equal(I.varietyCount('sapling'), 60);
  assert.equal(I.varietyCount('flowers'), 72);
  assert.equal(I.varietyDisplay('garden', 0), 'Duke blueberries');
  assert.equal(I.varietyDisplay('garden', 59), 'Wild Lowbush blueberries');
  assert.equal(I.varietyDisplay('sapling', 0), 'White Oak');

  // The Wild Lowbush knows only open country.
  for (let v = 55; v < 60; v++) {
    assert.equal(I.varietyInTerroir('garden', v, 'town1'), false, 'no lowbush in town soil');
    assert.equal(I.varietyInTerroir('garden', v, 'open'), true, 'the lowbush is the open country’s');
  }
  // No town holds them all; every town holds a working bench.
  for (const region of ['town1', 'town2', 'town7', 'open']) {
    let held = 0;
    for (let v = 0; v < 60; v++) if (I.varietyInTerroir('garden', v, region)) held++;
    assert.ok(held >= 20 && held < 60, `${region} holds a subset (${held}/60), never the whole bench`);
  }
  // Dealing is steady: the same ground and seed deal the same sort.
  assert.equal(I.pickVariety('garden', 'town1', 42), I.pickVariety('garden', 'town1', 42));
  const dealt = new Set();
  for (let seed = 1; seed <= 60; seed++) dealt.add(I.pickVariety('garden', 'town1', seed));
  assert.ok(dealt.size >= 10, `town 1 deals broadly (${dealt.size} distinct sorts in 60 plantings)`);
  for (const v of dealt) assert.ok(I.varietyInTerroir('garden', v, 'town1'), 'only its own soil’s sorts are dealt');
});

test('a planting is dealt its variety at planting, and the feed and sheet name it', async (t) => {
  const { handle, base, wsBase } = await startTestServer({});
  t.after(() => handle.close());
  const a = await joinPlayer(handle, base, wsBase, makeCredential(), 'Variety');
  Object.assign(a.p, { x: PLOT_ANCHORS[0][0] + 2.5, y: PLOT_ANCHORS[0][1] + 1.5 });
  act(a.conn);
  await waitFor(() => handle.store.homesteadByOwner(a.p.id));
  handle.store.addSeed(a.p.id, 'garden', 3);
  a.p.seeds = handle.store.seedsOf(a.p.id);
  send(a.conn, { t: 'gplant', i: 0, seed: 'garden' });
  const plot = handle.store.world ? null : null;
  await waitFor(() => handle.store.plantingsByPlot(0).length === 1 || handle.store.allPlantings().length === 1);
  const row = handle.store.allPlantings()[0];
  assert.ok(row.variety != null && row.variety >= 0 && row.variety < 60, 'the planting keeps a variety');
  assert.ok(handle.internals.varietyInTerroir('garden', row.variety, 'town1'), 'dealt from its own town’s soil');
  assert.notEqual(handle.internals.varietyDisplay('garden', row.variety), 'Wild Lowbush blueberries');

  // The state feed's plot rows carry the variety (6th field).
  await waitFor(() => {
    const s = [...a.conn.msgs].reverse().find((m) => m.t === 's' && m.hs && m.hs.length);
    if (!s) return false;
    const mine = s.hs.find((h) => h[0] === row.plot_id);
    return mine && mine[3].some((r) => r[5] === row.variety);
  });
  // The garden sheet names it.
  send(a.conn, { t: 'gopen', plot: row.plot_id });
  await waitFor(() => {
    const g = [...a.conn.msgs].reverse().find((m) => m.t === 'garden');
    return g && g.cells.some((c) => c && c.vari === handle.internals.varietyDisplay('garden', row.variety));
  });
  a.conn.ws.close();
});

'use strict';
// The doubling (item 10, Dec 31, 2026): the belt goes 44 -> 62 and
// the Vale is remade once on the new measure. What carries is the
// rebuild's whole discipline — the hero entire, the homestead
// re-homed, plantings re-set with their keeping, the Tending with
// the town, a fallen bundle's goods returned to their owner — and
// what resets is the remembered country: fresh dark over new land.
// The zones re-seed in the new Marches, Boulderback on his hill.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startTestServer } = require('./helper');
const { Store } = require('../lib/store');

test('the doubling: the country grows to 158x162 and everything Daniel keeps, carries', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bfw-v3-'));
  const dbPath = path.join(dir, 'world.db');

  // -- Boot 1: a lived-in world on the new measure.
  const first = await startTestServer({ dbPath });
  const S1 = first.handle.store;
  const I1 = first.handle.internals;
  assert.equal(I1.world.w, 158, 'the territory is 158 wide');
  assert.equal(I1.world.h, 162, 'and 162 tall');
  assert.equal(S1.worldMeta('vale_v3'), '1', 'a fresh world is born v3');
  const hero = S1.createPlayer('Carrier', 120, 'gardener');
  S1.setCharacter(hero.id, { level: 4, xp: 86, renown: 386, boons: ['green-fingers', 'bumper-harvest'], pending: 0, overflow: 17 });
  const plot = S1.allPlots()[0];
  S1.claimPlot(plot.plot_id, hero.id);
  S1.setHomeName(plot.plot_id, 'Carrier Cottage');
  const pl = S1.addPlanting(plot.plot_id, plot.x + 1, plot.y + 1, 'garden', Date.now() - 1000);
  S1.setPlantingGarden(pl.id, { planterId: hero.id, homeTownId: 1, growthMs: 5000, anchorAt: Date.now() - 1000, waterUntil: Date.now() + 100_000, lastYieldAt: 0 });
  const wild = S1.addPlanting(-1, 30, 30, 'sapling', Date.now() - 1000);
  S1.setPlantingGarden(wild.id, { planterId: hero.id, homeTownId: 1, growthMs: 0, anchorAt: Date.now() - 1000, waterUntil: 0, lastYieldAt: 0 });
  S1.addGear('bright-sword', { ownerId: hero.id });
  S1.addTending(1, 120);
  S1.addBundle(hero.id, 'Carrier', 40, 40, { berries: 2 }, Date.now());
  S1.setSeen(hero.id, 1, Buffer.alloc(64, 1));
  const seedsBefore = S1.seedsOf(hero.id);
  await first.handle.close();

  // -- The world forgets its v3 mark: the next boot must migrate it.
  const raw = new Store(dbPath);
  raw.db.prepare("DELETE FROM world_meta WHERE key = 'vale_v3'").run();
  raw.close();

  // -- Boot 2: the doubling runs.
  const second = await startTestServer({ dbPath });
  t.after(() => second.handle.close());
  const S2 = second.handle.store;
  const I2 = second.handle.internals;
  assert.equal(S2.worldMeta('vale_v3'), '1', 'the migration marks itself done');
  assert.equal(I2.world.w, 158); assert.equal(I2.world.h, 162);

  // The hero, whole.
  const row = S2.getPlayer(hero.id);
  assert.equal(row.level, 4); assert.equal(row.xp, 86); assert.equal(row.renown, 386);
  assert.deepEqual(JSON.parse(row.boons), ['green-fingers', 'bumper-harvest']);
  assert.equal(row.overflow, 17, 'overflow carries');
  assert.equal(S2.gearOf(hero.id).length, 1, 'gear carries');

  // The homestead, re-homed with its name; the planting re-set with
  // its keeping; the wild planting home as seed.
  const hs = S2.homesteadByOwner(hero.id);
  assert.ok(hs, 'the homestead stands again');
  assert.equal(hs.home_name, 'Carrier Cottage', 'the home name kept');
  const plantings = S2.plantingsByPlot(hs.plot_id);
  assert.equal(plantings.length, 1, 'the plot planting was re-set');
  assert.equal(plantings[0].type, 'garden');
  assert.equal(plantings[0].growth_ms, 5000, 'its growth kept');
  assert.equal(S2.seedsOf(hero.id).sapling, (seedsBefore.sapling || 0) + 1, 'the wild planting came home as seed');

  // The Tending is the town's, and it carried.
  assert.equal(S2.allTowns().find((x) => x.id === 1).tending, 120, 'the Tending carried to the new town');

  // The bundle's goods went home; the bundle is gone.
  assert.equal(S2.allBundles().length, 0, 'no bundle waits on gone ground');
  assert.equal(S2.stackCount(hero.id, 'berries'), 2, 'its goods are in the owner’s pouch');

  // Remembered country reset: fresh dark over new land.
  assert.equal(S2.seenOf(hero.id).length, 0, 'the seen country is wiped — said plainly, as designed');

  // The zones stand in the new Marches, Boulderback on open ground.
  for (const z of I2.zones()) {
    assert.equal(I2.bandOf(z.lair.x, z.lair.y), 'marches', `${z.name}'s lair stands in the Marches`);
  }
  const troll = I2.zones().find((z) => z.alphaName === 'Boulderback');
  assert.ok(troll.lair.x > I2.STONE_POS.x + 20, 'Boulderback’s lair is well east of the hollow, on open hill ground');
});

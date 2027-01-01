'use strict';
// The reachability audit (item 7, Dec 31, 2026): Daniel met a rock
// guy he could not get to — Boulderback's lair had been seated
// INSIDE the fellowship nook, whose only door opens for two heroes
// standing on two stones at once. A solo hero could never reach
// him. This audit walks the whole Vale on foot from the green, over
// the game's own passability, and proves every alpha's lair can be
// stood beside by one hero alone — and that every zone holds
// reachable hunting ground. The nook's interior is fellowship
// country by design and is NOT audited as solo ground; its gate
// mechanics are proven elsewhere.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./helper');

test('reachability: every alpha lair stands beside solo-reachable ground', async (t) => {
  const { handle } = await startTestServer();
  t.after(() => handle.close());
  const I = handle.internals;
  const world = I.world;
  const green = world.towns[0];
  // BFS over the game's own passability, from the green.
  const seen = new Set([green.cx + ',' + green.cy]);
  const queue = [[green.cx, green.cy]];
  while (queue.length) {
    const [x, y] = queue.pop();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (seen.has(k)) continue;
      if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) continue;
      if (!I.passable(nx, ny)) continue;
      seen.add(k); queue.push([nx, ny]);
    }
  }
  const reachable = (x, y) => seen.has(x + ',' + y);
  const besideReachable = (x, y) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]
    .some(([dx, dy]) => reachable(x + dx, y + dy));

  for (const z of I.zones()) {
    assert.ok(besideReachable(z.lair.x, z.lair.y),
      `${z.name}: ${z.alphaName}'s lair at (${z.lair.x},${z.lair.y}) must stand beside ground one hero can reach alone`);
    // The zone's hunting ground: a healthy share of its floor must
    // be solo-reachable (spawn points land all over the rect).
    let floor = 0, reach = 0;
    for (let y = z.y0; y <= z.y1; y++) for (let x = z.x0; x <= z.x1; x++) {
      const t = I.tileAt(x, y);
      if (t === '.' || t === 'f' || t === 'h' || t === 'w' || t === 'd') { floor++; if (reachable(x, y)) reach++; }
    }
    assert.ok(floor > 0 && reach / floor >= 0.5,
      `${z.name}: at least half its ground reachable solo (saw ${reach}/${floor})`);
  }
  // The Stone of the Promise stands in the open Commons.
  assert.ok(besideReachable(I.STONE_POS.x, I.STONE_POS.y), 'the Stone stands beside reachable ground');
});

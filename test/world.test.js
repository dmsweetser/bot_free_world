'use strict';
// The world's shape: client and server must agree on what is floor
// (drawn-solid == collision-solid), and the Vale's key routes must
// stay walkable no matter how full the dressing grows.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  generateTerrain, FLOOR, FORAGE, PLOT_ANCHORS, WORLD_W, WORLD_H, STONES,
} = require('../server');

test('client and server agree on which tiles are floor', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const m = html.match(/const FLOOR=new Set\(\[([^\]]+)\]\)/);
  assert.ok(m, 'client FLOOR set found in index.html');
  const clientSet = [...m[1].matchAll(/'([^'])'/g)].map((x) => x[1]);
  assert.deepEqual(clientSet.sort(), [...FLOOR].sort());
});

test('the Vale’s key routes stay walkable however full it grows', () => {
  const { grid } = generateTerrain();
  const at = (x, y) => (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H ? 'H' : grid[y][x]);
  // Breadth-first over floor tiles from the green.
  const seen = new Set(['28,30']);
  const queue = [[28, 30]];
  while (queue.length) {
    const [x, y] = queue.pop();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = nx + ',' + ny;
      if (!seen.has(k) && FLOOR.has(at(nx, ny))) { seen.add(k); queue.push([nx, ny]); }
    }
  }
  const reach = (x, y, label) => assert.ok(seen.has(x + ',' + y), `${label} is reachable on foot (${x},${y})`);
  const beside = (x, y, label) => assert.ok(
    [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => seen.has((x + dx) + ',' + (y + dy))),
    `${label}: a reachable tile beside it`);
  reach(28, 30, 'the green');
  beside(30, 27, 'the notice board');
  beside(32, 25, 'the material pile');
  // The barn site is a 4×3 foundation: some tile on its outer ring must
  // be reachable (that is where a bundle-carrier stands to lay it).
  let barnRing = false;
  for (let x = 32; x <= 37 && !barnRing; x++) for (let y = 23; y <= 27; y++) {
    if (x >= 33 && x <= 36 && y >= 24 && y <= 26) continue; // the foundation itself
    if (seen.has(x + ',' + y)) { barnRing = true; break; }
  }
  assert.ok(barnRing, 'the barn site: a reachable tile on its outer ring');
  PLOT_ANCHORS.forEach(([ax, ay], i) => reach(ax + 2, ay + 1, `plot ${i}'s center`));
  for (const s of STONES) reach(s.x, s.y, 'a standing stone');
  reach(52, 14, 'the fellowship gate approach');
  reach(45, 30, 'the stone bridge');
  // Every forage kind has at least one source a walker can gather from.
  for (const [type, spec] of Object.entries(FORAGE)) {
    let found = 0, gatherable = 0;
    for (let y = 0; y < WORLD_H; y++) for (let x = 0; x < WORLD_W; x++) {
      if (grid[y][x] !== spec.tile) continue;
      found++;
      for (const k of seen) {
        const [sx, sy] = k.split(',').map(Number);
        if (Math.hypot(sx + 0.5 - (x + 0.5), sy + 0.5 - (y + 0.5)) <= spec.range) { gatherable++; break; }
      }
    }
    assert.ok(found >= 10, `${type}: at least ten wild sources (got ${found})`);
    assert.ok(gatherable >= 1, `${type}: at least one source within gather range of a walkable tile`);
  }
});

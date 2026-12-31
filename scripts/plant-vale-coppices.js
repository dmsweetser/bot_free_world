'use strict';
// ONE-TIME world edit, by Daniel's explicit direction (Dec 31, 2026).
//
// The founding Vale's terrain was generated before coppices existed
// and — by the Phase B migration law — a founded world's stored
// terrain is never re-rolled or re-dressed by the game. So the live
// Vale had no coppice forage: its arrows came only from drops, caches,
// and the chest. Daniel's call: plant coppices in the Vale by hand,
// once, the way newly generated country receives them.
//
// What this does, and nothing else:
//   - reads the stored world grid from world_meta,
//   - chooses 5 tiles (the count a newly generated town receives:
//     scatter(5, 'y', ...) in the town generator) by the Vale dressing
//     pass's own rules — open grass ('.'), never on a plot, never on
//     the river column, Chebyshev distance >= 6 from the green, clear
//     of the chest/board/notables/lairs that stand on the land,
//   - turns those 5 tiles into 'y' (coppice) and writes the grid back.
//
// It touches no other table and no other tile. It refuses to run
// unless the world is exactly the one-town Vale with zero coppices
// already present, so it can never be re-run by accident.
//
// Usage: node scripts/plant-vale-coppices.js <path-to-bot_free_world.db>
// Prints a JSON summary of what was planted, where.
const Database = require('better-sqlite3');

const dbPath = process.argv[2];
if (!dbPath) { console.error('usage: plant-vale-coppices.js <db path>'); process.exit(2); }

const VILLAGE = { x: 28, y: 30 }; // the Vale green (server.js)
const PLOT_W = 5, PLOT_H = 4;     // server.js
const COUNT = 5;                  // a new town's coppice count
// Lair positions of the Vale's named zones (VALE_ZONES in server.js) —
// objects standing on the land; keep coppices clear of them.
const LAIRS = [[44, 5], [6, 52], [19, 55], [57, 14]];

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const db = new Database(dbPath);
const gridStr = db.prepare("SELECT value FROM world_meta WHERE key = 'grid'").get()?.value;
const W = Number(db.prepare("SELECT value FROM world_meta WHERE key = 'w'").get()?.value);
const H = Number(db.prepare("SELECT value FROM world_meta WHERE key = 'h'").get()?.value);
const towns = db.prepare('SELECT * FROM towns').all();
if (!gridStr || W !== 64 || H !== 64) { console.error('REFUSING: world is not the 64x64 founding canvas'); process.exit(1); }
if (towns.length !== 1 || towns[0].name !== 'The Vale') { console.error('REFUSING: expected exactly one town, the Vale'); process.exit(1); }
const town = towns[0];

const grid = gridStr.split('');
const at = (x, y) => grid[y * W + x];
const yBefore = grid.filter((c) => c === 'y').length;
if (yBefore !== 0) { console.error(`REFUSING: grid already holds ${yBefore} coppice tiles`); process.exit(1); }

const plots = db.prepare('SELECT x, y FROM plots WHERE town_id = ?').all(town.id);
const inPlot = (x, y) => plots.some((p) => x >= p.x && x < p.x + PLOT_W && y >= p.y && y < p.y + PLOT_H);
const chebV = (x, y) => Math.max(Math.abs(x - VILLAGE.x), Math.abs(y - VILLAGE.y));
const objects = [
  [town.chest_x, town.chest_y], [town.board_x, town.board_y],
  ...db.prepare('SELECT x, y FROM notables').all().map((n) => [n.x, n.y]),
  ...LAIRS,
];
const nearObject = (x, y) => objects.some(([ox, oy]) => Math.max(Math.abs(x - ox), Math.abs(y - oy)) < 2);
// The Vale dressing pass's own `open()` + the coppice rule (chebV >= 6),
// with one deliberate bound: a generated town's canvas keeps its
// coppices within ~22 tiles of its green, so the Vale's are planted
// in the matching band (6..24) — the near wilds and forest edges,
// not the world's rim.
const open = (x, y) => x >= 2 && y >= 2 && x < W - 2 && y < H - 2
  && at(x, y) === '.' && !inPlot(x, y) && chebV(x, y) >= 6 && chebV(x, y) <= 24 && x !== 47 && !nearObject(x, y);

const candidates = [];
for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) if (open(x, y)) candidates.push([x, y]);
const rng = mulberry32(20261231);
for (let i = candidates.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [candidates[i], candidates[j]] = [candidates[j], candidates[i]]; }
const chosen = [];
for (const [x, y] of candidates) {
  if (chosen.length >= COUNT) break;
  if (chosen.some(([cx, cy]) => Math.max(Math.abs(x - cx), Math.abs(y - cy)) < 5)) continue; // spread out
  chosen.push([x, y]);
}
if (chosen.length < COUNT) { console.error(`REFUSING: only ${chosen.length} suitable tiles`); process.exit(1); }
chosen.sort((a, b) => a[1] - b[1] || a[0] - b[0]);

const crypto = require('node:crypto');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const before = gridStr;
for (const [x, y] of chosen) grid[y * W + x] = 'y';
const after = grid.join('');
db.transaction(() => {
  db.prepare("UPDATE world_meta SET value = ? WHERE key = 'grid'").run(after);
})();
const area = (x, y) => {
  const ns = y < VILLAGE.y - 3 ? 'north' : y > VILLAGE.y + 3 ? 'south' : '';
  const ew = x < VILLAGE.x - 3 ? 'west' : x > VILLAGE.x + 3 ? 'east' : '';
  return `${(ns + ew) || 'near'} the green, ${chebV(x, y)} tiles out`;
};
console.log(JSON.stringify({
  planted: chosen.map(([x, y]) => ({ x, y, area: area(x, y) })),
  coppicesBefore: yBefore,
  coppicesAfter: after.split('').filter((c) => c === 'y').length,
  gridShaBefore: sha(before),
  gridShaAfter: sha(after),
}, null, 2));
db.close();

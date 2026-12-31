'use strict';
// bot_free_world — a small, slow MMO: a vale that remembers you.
//
// One Node process: Express serves a single-file client, JSON auth
// endpoints live under /auth/*, and the game runs over one WebSocket,
// server-authoritative at 10 Hz. State that must survive restarts lives
// in SQLite (better-sqlite3); sessions, tickets and challenges are
// in-memory only.
//
// The point of the design: entry and continued presence are gated on
// WebAuthn user verification (a passkey + biometric/PIN check). There is
// no password, email-code, API-key or cookie route in — an AI agent has
// no authenticator and cannot produce a UV assertion, so it cannot enter
// at all; and the presence pulse means even a human-mediated entry
// expires within seconds once the human stops answering.

const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const { Store } = require('./lib/store');
const { b64uEncode, b64uDecode } = require('./lib/b64u');
const wa = require('./lib/webauthn');

const TICK_MS = 100; // 10 Hz simulation
const TICKET_TTL_MS = 60_000; // entry tickets: single-use, 60 seconds
const CHALLENGE_TTL_MS = 5 * 60_000; // register/enter/author ceremonies
const PULSE_INTERVAL_MS = 5 * 60_000; // presence pulse cadence (default 5 min)
const PULSE_TIMEOUT_MS = 30_000; // answer the pulse within 30 s or leave
const GATE_HOLD_MS = 3_000; // both stones held this long…
const GATE_OPEN_MS = 15_000; // …opens the way this long
const AD_RUN_MS = 7 * 24 * 3600_000; // approved notices run 7 days

const WORLD_W = 64;
const WORLD_H = 64;
const VILLAGE = { x: 28, y: 30 }; // the green; where the fallen wake

// ---------------------------------------------------------------------------
// The Vale — classes, gear, monsters, plants
// ---------------------------------------------------------------------------
// Standing (called XP in the plumbing) is earned mostly by place-actions —
// planting, harvesting, watering a neighbor, raising the village works —
// and only lightly by driving off a nuisance monster. Levels raise HP and
// attack a little; they are a record of belonging, not a treadmill.
const CLASSES = {
  wayfarer:   { hp: 26, atk: 7,  def: 2, speed: 5.4, luck: 1 },   // balanced, quickest on foot
  lorekeeper: { hp: 18, atk: 11, def: 1, speed: 4.6, luck: 1 },   // fragile, hardest-hitting
  warden:     { hp: 40, atk: 6,  def: 5, speed: 4.3, luck: 1 },   // tanky
  gardener:   { hp: 24, atk: 6,  def: 2, speed: 4.6, luck: 1.6 }, // modest, luckier drops
};
const CLASS_NAMES = Object.keys(CLASSES);
const WEAPONS = [
  { name: 'Hedge Knife', bonus: 0 },
  { name: "Huntsman's Blade", bonus: 3 },
  { name: 'Bright Sword', bonus: 6 },
  { name: 'Star-forged Blade', bonus: 10 },
];
const ARMOR = [
  { name: 'Cloth Coat', bonus: 0 },
  { name: 'Leather Jerkin', bonus: 2 },
  { name: 'Ring-mail', bonus: 4 },
  { name: 'Star-silver Mail', bonus: 7 },
];
// kind index is the wire order: 0 goblin, 1 great wolf, 2 forest spider, 3 cave troll
// spd is tiles per second (actors now glide on float positions).
const MONSTER_KINDS = [
  { name: 'goblin',        hp: 20,  atk: 4,  def: 0, xp: 5,   spd: 3.2, aggro: 4, drop: 0.30, maxTier: 2, respawnMs: 90_000,  count: 18, seedDrop: 0.35, seedType: 'garden' },
  { name: 'great wolf',    hp: 16,  atk: 6,  def: 0, xp: 6,   spd: 4.6, aggro: 5, drop: 0.30, maxTier: 2, respawnMs: 120_000, count: 11, seedDrop: 0.30, seedType: 'sapling' },
  { name: 'forest spider', hp: 26,  atk: 7,  def: 1, xp: 8,   spd: 3.2, aggro: 4, drop: 0.38, maxTier: 3, respawnMs: 120_000, count: 10, seedDrop: 0.40, seedType: 'flowers' },
  { name: 'cave troll',    hp: 130, atk: 14, def: 3, xp: 25,  spd: 2.5, aggro: 6, drop: 1.0,  maxTier: 3, respawnMs: 180_000, count: 2,  seedDrop: 1.0,  seedType: null },
];
const PLANT_TYPES = ['sapling', 'garden', 'flowers'];
// Forage — every seed in the Vale is found, never given. Berry bushes
// bear garden seeds, wildflower patches hold flower seeds, and the
// great oaks drop the acorns that grow into saplings. A gathered source
// rests (regrows) on a wall-clock timer before it can be gathered again.
const FORAGE = {
  garden:  { tile: 'b', range: 1.9,  regrowMs: 12 * 60_000, label: 'berry bush',       verb: 'Gather garden seeds' },
  flowers: { tile: 'w', range: 1.35, regrowMs: 8 * 60_000,  label: 'wildflower patch', verb: 'Gather flower seeds' },
  sapling: { tile: 'O', range: 1.9,  regrowMs: 10 * 60_000, label: 'great oak',        verb: 'Gather fallen acorns' },
};
const FORAGE_TYPES = ['garden', 'flowers', 'sapling']; // wire order in the fg feed
const SEED_NOUN = { sapling: ['acorn', 'acorns'], garden: ['garden seed', 'garden seeds'], flowers: ['flower seed', 'flower seeds'] };
const SEED_NEED = { sapling: 'an acorn', garden: 'a garden seed', flowers: 'a flower seed' };
const SEED_WHERE = {
  sapling: 'Oaks drop them — look for fallen acorns beneath the great oaks.',
  garden: 'Berry bushes in the wilds are heavy with them.',
  flowers: 'Wildflower patches in the meadows hold them.',
};
const PLANT_LABEL = { sapling: 'a sapling', garden: 'a garden row', flowers: 'flowers' };
const HARVEST = { sapling: { acorns: 2, standing: 15 }, garden: { acorns: 4, standing: 15 }, flowers: { acorns: 0, standing: 20 } };
const MAX_PLANTS_PER_PLOT = 12;
const PROJECT = { key: 'barn', goal: 30 }; // "Raise the harvest barn"

// Homesteads: ~24 claimable plots (5×4 tiles) ringed around the village.
const PLOT_W = 5;
const PLOT_H = 4;
const PLOT_ANCHORS = [
  [14, 14], [21, 14], [33, 14], [40, 14], [14, 8], [24, 8], [34, 8], [6, 14],
  [8, 20], [40, 20], [2, 26], [6, 34], [40, 26], [10, 36], [18, 36], [26, 36],
  [24, 46], [34, 48], [38, 34], [48, 26], [48, 34], [56, 26], [56, 34], [48, 44],
];
const BOARD_POS = { x: 30, y: 27 }; // the notice board, at the green
const PILE_POS = { x: 32, y: 25 }; // the project's material pile
const BARN_RECT = { x0: 33, y0: 24, x1: 36, y1: 26 }; // the barn site / barn

// The fellowship gate: two standing stones; the way into the troll
// hollow's treasure nook opens only while two distinct players stand on
// both stones at once. Progress past it takes two verified-present
// humans acting together — no single body, however tireless, suffices.
const STONES = [{ x: 50, y: 11 }, { x: 50, y: 17 }];
const GATE_TILE = { x: 53, y: 14 };
const NOOK = { x0: 54, y0: 9, x1: 61, y1: 19 };

function xpNeed(level) { return 40 + (level - 1) * 60; }
function maxHp(p) { return CLASSES[p.cls].hp + (p.level - 1) * 6; }
function effAtk(p) { return CLASSES[p.cls].atk + (p.level - 1) * 2 + WEAPONS[p.weaponTier].bonus; }
function effDef(p) { return CLASSES[p.cls].def + ARMOR[p.armorTier].bonus; }
function plotIdAt(x, y) {
  for (let i = 0; i < PLOT_ANCHORS.length; i++) {
    const [ax, ay] = PLOT_ANCHORS[i];
    if (x >= ax && x < ax + PLOT_W && y >= ay && y < ay + PLOT_H) return i;
  }
  return -1;
}
const inNook = (x, y) => x >= NOOK.x0 && x <= NOOK.x1 && y >= NOOK.y0 && y <= NOOK.y1;
const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));

// Deterministic PRNG so the Vale has the same shape on every boot.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Terrain legend:
//   '.' grass   'd' dirt path   'f' dark-forest floor   'h' hollow earth
//   'p' homestead plot (tilled soil)   'o' orchard tree   'T' tree   'H' misty hill
//   '~' river   '=' stone bridge   'B' burrow home   'S' standing stone
//   'G' fellowship gate   'M' material pile   'N' barn site   'n' barn (built)
//   'P' notice board
//   'O' great oak (forage: acorns)   'b' berry bush (forage: garden seeds)
//   'w' wildflower patch (floor; forage: flower seeds)
//   'e' hedgerow   'r' boulder   'c' crates — solid dressing
const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);

function generateTerrain() {
  const rnd = mulberry32(20261230);
  const g = [];
  for (let y = 0; y < WORLD_H; y++) g.push(new Array(WORLD_W).fill('.'));
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < WORLD_W && y < WORLD_H) g[y][x] = c; };
  // Misty hills ring the map edge.
  for (let i = 0; i < WORLD_W; i++) { set(i, 0, 'H'); set(i, 1, 'H'); set(i, WORLD_H - 1, 'H'); set(i, WORLD_H - 2, 'H'); }
  for (let i = 0; i < WORLD_H; i++) { set(0, i, 'H'); set(1, i, 'H'); set(WORLD_W - 1, i, 'H'); set(WORLD_W - 2, i, 'H'); }
  for (let n = 0; n < 90; n++) {
    const edge = Math.floor(rnd() * 4);
    const x = edge === 0 ? 2 + Math.floor(rnd() * 4) : edge === 1 ? WORLD_W - 6 + Math.floor(rnd() * 4) : 2 + Math.floor(rnd() * (WORLD_W - 4));
    const y = edge === 2 ? 2 + Math.floor(rnd() * 4) : edge === 3 ? WORLD_H - 6 + Math.floor(rnd() * 4) : 2 + Math.floor(rnd() * (WORLD_H - 4));
    set(x, y, 'H');
  }
  // The dark forest, south-west corner.
  for (let y = 42; y <= 61; y++) for (let x = 2; x <= 21; x++) { set(x, y, 'f'); if (rnd() < 0.5) set(x, y, 'T'); }
  // The river runs north–south through the east of the Vale.
  for (let y = 2; y <= 61; y++) { set(45, y, '~'); set(46, y, '~'); }
  // Scattered trees and hills in the east.
  for (let n = 0; n < 70; n++) {
    const x = 48 + Math.floor(rnd() * 14), y = 3 + Math.floor(rnd() * 58);
    if (g[y][x] === '.') set(x, y, rnd() < 0.6 ? 'T' : 'H');
  }
  // Dirt paths: the high street and the lane to the green.
  for (let x = 6; x <= 45; x++) set(x, 30, 'd');
  for (let y = 16; y <= 46; y++) set(28, y, 'd');
  // A stone bridge carries the high street over the river.
  set(45, 30, '='); set(46, 30, '='); set(45, 31, '='); set(46, 31, '=');
  // The orchard, south-east of the green. Its fruit ripens on real time.
  for (let x = 34; x <= 42; x += 2) for (let y = 38; y <= 46; y += 2) set(x, y, 'o');
  // Round-door burrow homes west of the green.
  for (const [x, y] of [[22, 25], [24, 23], [21, 28], [25, 27], [23, 21]]) set(x, y, 'B');
  // Trees scattered through the open Vale.
  for (let n = 0; n < 150; n++) {
    const x = 3 + Math.floor(rnd() * 58), y = 3 + Math.floor(rnd() * 58);
    if (g[y][x] === '.') set(x, y, 'T');
  }
  // The green itself, kept clear.
  for (let y = 27; y <= 33; y++) for (let x = 25; x <= 31; x++) if (g[y][x] === 'T' || g[y][x] === 'o') set(x, y, '.');
  // A cleared corridor from the bridge toward the hollow.
  for (let y = 10; y <= 34; y++) if (g[y][47] !== '~') set(47, y, '.');
  // The troll hollow: stony approach, the two standing stones.
  for (let y = 10; y <= 18; y++) for (let x = 48; x <= 52; x++) set(x, y, 'h');
  for (const s of STONES) set(s.x, s.y, 'S');
  // The treasure nook: walled with hills, one gated gap on its west side.
  for (let y = 8; y <= 20; y++) set(53, y, 'T');
  set(GATE_TILE.x, GATE_TILE.y, 'G');
  for (let x = 54; x <= 62; x++) { set(x, 8, 'H'); set(x, 20, 'H'); }
  for (let y = 8; y <= 20; y++) set(62, y, 'H');
  for (let y = NOOK.y0; y <= NOOK.y1; y++) for (let x = NOOK.x0; x <= NOOK.x1; x++) set(x, y, 'h');
  set(GATE_TILE.x, GATE_TILE.y, 'G');
  // Homesteads ring the village: tilled plots over ordinary ground.
  for (const [ax, ay] of PLOT_ANCHORS) {
    for (let y = ay; y < ay + PLOT_H; y++) for (let x = ax; x < ax + PLOT_W; x++) {
      if (['.', 'd', 'f', 'T', 'H', 'h'].includes(g[y][x])) set(x, y, 'p');
    }
  }
  // The village works: material pile, barn site, notice board.
  for (let y = BARN_RECT.y0; y <= BARN_RECT.y1; y++) for (let x = BARN_RECT.x0; x <= BARN_RECT.x1; x++) set(x, y, 'N');
  set(PILE_POS.x, PILE_POS.y, 'M');
  set(BOARD_POS.x, BOARD_POS.y, 'P');
  // -- Dressing pass ------------------------------------------------------
  // A separate seed stream laid over the finished world, so the Vale's
  // bones (forest, river, plots, works) never move: a fuller Vale —
  // more trees and boulders, hedge rows, crates by the works — and the
  // forage sources the seed economy lives on. Only open ground is ever
  // replaced, and never on paths, plots, the green, or the hollow road.
  {
    const d = mulberry32(777001);
    const inPlot = (x, y) => PLOT_ANCHORS.some(([ax, ay]) => x >= ax && x < ax + PLOT_W && y >= ay && y < ay + PLOT_H);
    const chebV = (x, y) => Math.max(Math.abs(x - VILLAGE.x), Math.abs(y - VILLAGE.y));
    const open = (x, y) => x >= 2 && y >= 2 && x < WORLD_W - 2 && y < WORLD_H - 2
      && g[y][x] === '.' && !inPlot(x, y) && chebV(x, y) > 3 && x !== 47;
    const hedge = (x, y) => { if (open(x, y)) set(x, y, 'e'); };
    for (let x = 18; x <= 22; x++) hedge(x, 26); // north of the green
    for (let x = 18; x <= 23; x++) hedge(x, 23); // by the burrow homes
    for (const y of [38, 40, 42, 46]) hedge(33, y); // the orchard's west edge
    for (const x of [8, 10, 12, 14, 16, 40, 41, 42, 43, 44]) hedge(x, 32); // south of the high street
    for (const [x, y] of [[31, 24], [31, 23], [20, 24], [37, 27]]) if (open(x, y)) set(x, y, 'c');
    const scatter = (n, ch, okFn) => {
      let placed = 0, tries = 0;
      while (placed < n && tries++ < n * 80) {
        const x = 3 + Math.floor(d() * 58), y = 3 + Math.floor(d() * 58);
        if (okFn(x, y)) { set(x, y, ch); placed++; }
      }
    };
    scatter(80, 'T', (x, y) => open(x, y)); // a fuller canopy over the open Vale
    scatter(22, 'r', (x, y) => open(x, y) && (x >= 46 || chebV(x, y) > 14)); // boulders in the far fields
    scatter(14, 'b', (x, y) => open(x, y) && chebV(x, y) >= 6 && chebV(x, y) <= 30); // berry bushes in the wilds
    scatter(16, 'w', (x, y) => x >= 2 && y >= 2 && x < WORLD_W - 2 && y < WORLD_H - 2
      && g[y][x] === '.' && !inPlot(x, y) && chebV(x, y) > 2 && x !== 47); // wildflower patches in the meadows
    // Great oaks: some of the Vale's ordinary trees, chosen by the stream.
    let oaks = 0, tries = 0;
    while (oaks < 14 && tries++ < 4000) {
      const x = 3 + Math.floor(d() * 58), y = 3 + Math.floor(d() * 58);
      if (g[y][x] !== 'T') continue;
      if (x >= 53) continue; // the nook's wall keeps its own trees
      if (x <= 24 && y >= 40) continue; // the dark forest keeps its own
      set(x, y, 'O'); oaks++;
    }
  }
  return { grid: g, str: g.map((r) => r.join('')).join('') };
}

// ---------------------------------------------------------------------------
// Server factory (tests inject a temp DB, fast pulses, tiny growth times)
// ---------------------------------------------------------------------------
function createServer(overrides = {}) {
  const cfg = {
    dbPath: overrides.dbPath ?? ':memory:',
    rpId: overrides.rpId ?? 'localhost',
    origins: overrides.origins ?? ['http://localhost'],
    pulseIntervalMs: overrides.pulseIntervalMs ?? PULSE_INTERVAL_MS,
    pulseTimeoutMs: overrides.pulseTimeoutMs ?? PULSE_TIMEOUT_MS,
    gateHoldMs: overrides.gateHoldMs ?? GATE_HOLD_MS,
    gateOpenMs: overrides.gateOpenMs ?? GATE_OPEN_MS,
    ticketTtlMs: overrides.ticketTtlMs ?? TICKET_TTL_MS,
    growMs: overrides.growMs ?? 30 * 3600_000, // one growth stage ≈ 30 h; grown ≈ 2½ days
    waterBonusMs: overrides.waterBonusMs ?? 6 * 3600_000,
    waterCooldownMs: overrides.waterCooldownMs ?? 8 * 3600_000,
    ripenMs: overrides.ripenMs ?? 15 * 60_000, // orchard fruit ripens again
    forageRegrowMs: overrides.forageRegrowMs ?? { garden: FORAGE.garden.regrowMs, flowers: FORAGE.flowers.regrowMs, sapling: FORAGE.sapling.regrowMs },
    authorCredIds: overrides.authorCredIds ?? [],
    projectGoal: overrides.projectGoal ?? PROJECT.goal,
  };

  const store = new Store(cfg.dbPath);
  let terrain = generateTerrain();
  const tileAt = (x, y) => (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H ? 'H' : terrain.grid[y][x]);

  // The village project persists; a finished barn stands in the terrain.
  let project = store.project(PROJECT.key, cfg.projectGoal);
  if (project.done_at) applyBarn();
  function applyBarn() {
    for (let y = BARN_RECT.y0; y <= BARN_RECT.y1; y++)
      for (let x = BARN_RECT.x0; x <= BARN_RECT.x1; x++) terrain.grid[y][x] = 'n';
    terrain = { grid: terrain.grid, str: terrain.grid.map((r) => r.join('')).join('') };
  }

  // Orchard ripening: each orchard tree bears a ripe acorn on a real-time
  // timer. Golden acorns come only from growing things in the Vale.
  const orchardTiles = [];
  for (let y = 0; y < WORLD_H; y++) for (let x = 0; x < WORLD_W; x++) if (terrain.grid[y][x] === 'o') orchardTiles.push({ x, y });
  const ripeAt = new Map();
  {
    const t0 = Date.now();
    for (const t of orchardTiles) ripeAt.set(t.x + ',' + t.y, t0 + Math.random() * cfg.ripenMs);
  }

  // Forage nodes: every berry bush, wildflower patch, and great oak in
  // the terrain is a seed source. Readiness is a wall-clock timestamp
  // per node; a gathered source rests until its regrow moment.
  const forageNodes = [];
  for (let y = 0; y < WORLD_H; y++) for (let x = 0; x < WORLD_W; x++) {
    const t = terrain.grid[y][x];
    for (const type of FORAGE_TYPES) if (FORAGE[type].tile === t) forageNodes.push({ x, y, type });
  }
  const forageReady = new Map();
  {
    const t0 = Date.now();
    for (const n of forageNodes) forageReady.set(n.x + ',' + n.y, t0 + Math.random() * 20_000);
  }
  // The nearest ready forage source within its gather range, if any.
  function forageNodeNear(p, now) {
    let best = null, bd = Infinity;
    for (const n of forageNodes) {
      if ((forageReady.get(n.x + ',' + n.y) ?? 0) > now) continue;
      const d = distToTile(p, n.x, n.y);
      if (d <= FORAGE[n.type].range && d < bd) { bd = d; best = n; }
    }
    return best;
  }

  // Growth stage from stored timestamps: 0 seed, 1 sprout, 2 grown.
  function stageOf(planting, now) {
    const eff = now - planting.planted_at + planting.water_bonus_ms;
    return Math.max(0, Math.min(2, Math.floor(eff / cfg.growMs)));
  }

  const players = new Map(); // playerId -> runtime player
  const monsters = [];
  const gate = { bothSince: 0, openUntil: 0, stones: [0, 0] };
  const pending = new Map(); // ceremony session id -> {kind, credId?, challenge, exp}
  const tickets = new Map(); // ticket -> {playerId, exp}
  const pulses = new Map(); // playerId -> {challenge, deadline}
  const authorTokens = new Map(); // token -> {credId, exp}

  // passable(x, y, isMonster, now): the gate tile opens only for
  // players, and only while the fellowship gate stands open.
  const passable = (x, y, isMonster, now) => {
    const t = tileAt(x, y);
    if (t === 'G') return !isMonster && now < gate.openUntil;
    return FLOOR.has(t);
  };

  // -- smooth movement -----------------------------------------------------
  // Positions are floats in tile units; an actor's position is its
  // center, so tile (tx, ty) spans [tx, tx+1) and its center is
  // (tx + 0.5, ty + 0.5). Movement integrates a velocity each tick and
  // resolves collision as a circle against solid tiles, one axis at a
  // time, so actors slide along walls instead of sticking to them.
  const ACTOR_R = 0.32;
  function tileSolidFor(tx, ty, isMonster, now) {
    const t = tileAt(tx, ty);
    if (t === 'G') return isMonster || now >= gate.openUntil;
    return !FLOOR.has(t);
  }
  function canStand(x, y, r, isMonster, now) {
    const x0 = Math.floor(x - r), x1 = Math.floor(x + r);
    const y0 = Math.floor(y - r), y1 = Math.floor(y + r);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      if (!tileSolidFor(tx, ty, isMonster, now)) continue;
      const cx = Math.max(tx, Math.min(x, tx + 1));
      const cy = Math.max(ty, Math.min(y, ty + 1));
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < r * r) return false;
    }
    return true;
  }
  function slideMove(e, vx, vy, dt, r, isMonster, now) {
    const nx = e.x + vx * dt;
    if (canStand(nx, e.y, r, isMonster, now)) e.x = nx;
    const ny = e.y + vy * dt;
    if (canStand(e.x, ny, r, isMonster, now)) e.y = ny;
  }
  const distToTile = (p, tx, ty) => Math.hypot(tx + 0.5 - p.x, ty + 0.5 - p.y);
  // Nearest tile of a given type whose center is within `range` of the
  // actor — interactions resolve by real distance from where collision
  // actually stops the actor, not by an ideal tile.
  function nearTileType(p, ch, range) {
    let best = null, bd = range;
    const x0 = Math.floor(p.x - range - 1), x1 = Math.floor(p.x + range + 1);
    const y0 = Math.floor(p.y - range - 1), y1 = Math.floor(p.y + range + 1);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      if (tileAt(tx, ty) !== ch) continue;
      const d = distToTile(p, tx, ty);
      if (d < bd) { bd = d; best = { x: tx, y: ty }; }
    }
    return best;
  }
  // 8-way facing index from a direction vector: 0 E, then clockwise.
  function faceIdxOf(fx, fy) {
    if (!fx && !fy) return 2;
    return ((Math.round(Math.atan2(fy, fx) / (Math.PI / 4)) % 8) + 8) % 8;
  }

  function spawnPoint() {
    for (let r = 0; r < 6; r++)
      for (let y = VILLAGE.y - r; y <= VILLAGE.y + r; y++)
        for (let x = VILLAGE.x - r; x <= VILLAGE.x + r; x++)
          if (FLOOR.has(tileAt(x, y))) return { x, y };
    return { ...VILLAGE };
  }

  // The village and the homestead ring are a spawn-safe zone: nothing
  // hostile appears within reach of the green, nor on a homestead or
  // its apron. The wilds beyond are well stocked — the Vale outside
  // the town is not a safe place, and was never meant to be.
  const SAFE_R = 6;
  const nearPlot = (x, y) => PLOT_ANCHORS.some(([ax, ay]) =>
    x >= ax - 1 && x < ax + PLOT_W + 1 && y >= ay - 1 && y < ay + PLOT_H + 1);
  let trollFlip = 0;
  function monsterSpawnPos(kindIdx) {
    for (let tries = 0; tries < 400; tries++) {
      let x, y;
      if (kindIdx === 3) { const h = [[56, 12], [58, 16]][trollFlip++ % 2]; x = h[0]; y = h[1]; } // the trolls keep to their nook
      else if (kindIdx === 2) { // spiders: the dark forest, and the east woods
        if (Math.random() < 0.6) { x = 4 + Math.floor(Math.random() * 16); y = 43 + Math.floor(Math.random() * 17); }
        else { x = 48 + Math.floor(Math.random() * 13); y = 4 + Math.floor(Math.random() * 56); }
      } else if (kindIdx === 1) { // wolves: the outer wilds — edges and far fields only
        x = 3 + Math.floor(Math.random() * 58); y = 3 + Math.floor(Math.random() * 58);
        if (cheb(x, y, VILLAGE.x, VILLAGE.y) < 13) continue;
      } else { // goblins: the wilds at large, kept off the village's doorstep
        x = 3 + Math.floor(Math.random() * 58); y = 3 + Math.floor(Math.random() * 58);
        if (cheb(x, y, VILLAGE.x, VILLAGE.y) < 9) continue;
      }
      if (!FLOOR.has(tileAt(x, y))) continue;
      if (plotIdAt(x, y) >= 0 || nearPlot(x, y)) continue; // homesteads stay safe
      if (cheb(x, y, VILLAGE.x, VILLAGE.y) <= SAFE_R) continue;
      if (kindIdx !== 3 && inNook(x, y)) continue;
      return { x, y };
    }
    return null;
  }

  function spawnMonster(kindIdx) {
    const spec = MONSTER_KINDS[kindIdx];
    const pos = monsterSpawnPos(kindIdx);
    if (!pos) return;
    monsters.push({
      kind: kindIdx, x: pos.x + 0.5, y: pos.y + 0.5, hp: spec.hp, maxHp: spec.hp,
      moveCdUntil: 0, biteCdUntil: 0, deadUntil: 0, home: pos,
      fx: 0, fy: 1, wdx: 0, wdy: 0, wanderUntil: 0,
    });
  }
  MONSTER_KINDS.forEach((spec, i) => { for (let n = 0; n < spec.count; n++) spawnMonster(i); });

  // -- standing / persistence helpers --------------------------------------
  function persist(p) {
    store.setProgress(p.id, { level: p.level, xp: p.xp, renown: p.renown, weaponTier: p.weaponTier, armorTier: p.armorTier });
  }
  function awardStanding(p, n, now) {
    p.renown += n;
    p.xp += n;
    while (p.xp >= xpNeed(p.level)) {
      p.xp -= xpNeed(p.level);
      p.level += 1;
      p.hp = maxHp(p); // level-up fully heals
    }
    persist(p);
  }
  const sendNote = (p, text) => { if (p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'note', text })); };

  // -- HTTP layer -----------------------------------------------------------
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  const publicDir = path.join(__dirname, 'public');

  const cleanName = (v) => String(v ?? '').replace(/[<>&"']/g, '').trim().slice(0, 24);
  const cleanText = (v) => String(v ?? '').replace(/[<>&"']/g, '').replace(/\s+/g, ' ').trim();
  const URL_RE = /(https?:|www\.|\.com\b|\.net\b|\.org\b|\.io\b|\.co\b|\.dev\b|\.app\b)/i;

  function newSession(kind, credId) {
    const id = b64uEncode(crypto.randomBytes(16));
    const challenge = crypto.randomBytes(32);
    pending.set(id, { kind, credId, challenge, exp: Date.now() + CHALLENGE_TTL_MS });
    return { id, challenge: b64uEncode(challenge) };
  }
  function takeSession(id, kind) {
    const s = pending.get(id);
    if (!s) return null;
    pending.delete(id);
    if (s.kind !== kind || Date.now() > s.exp) return null;
    return s;
  }

  // Verify a wire-format assertion ({authenticatorData, clientDataJSON,
  // signature} as base64url) against the stored credential and the
  // expected challenge. Returns {playerId, credId} or null. The store
  // row uses snake_case, so map sign_count explicitly.
  function checkAssertion(credId, response, expectedChallenge) {
    const cred = store.getCredential(credId);
    if (!cred || !response) return null;
    try {
      const out = wa.verifyAssertion(
        { jwk: cred.jwk, signCount: cred.sign_count },
        {
          challenge: expectedChallenge, rpId: cfg.rpId, origins: cfg.origins,
          authData: b64uDecode(response.authenticatorData || ''),
          clientDataJSON: b64uDecode(response.clientDataJSON || ''),
          signature: b64uDecode(response.signature || ''),
        }
      );
      store.setSignCount(credId, out.signCount);
      return { playerId: cred.player_id, credId };
    } catch {
      return null;
    }
  }
  function mintTicket(playerId) {
    const ticket = b64uEncode(crypto.randomBytes(24));
    tickets.set(ticket, { playerId, exp: Date.now() + cfg.ticketTtlMs });
    return ticket;
  }
  const getOptions = (s, credId) => ({
    challenge: s.challenge,
    rpId: cfg.rpId,
    allowCredentials: [{ type: 'public-key', id: credId }],
    userVerification: 'required',
    timeout: 120_000,
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
  app.get('/author', (req, res) => res.sendFile(path.join(publicDir, 'author.html')));

  // Register: create a character bound to a fresh passkey.
  app.post('/auth/register/start', (req, res) => {
    const name = cleanName(req.body?.name);
    const clsIn = req.body?.cls ?? req.body?.class;
    const cls = CLASS_NAMES.includes(clsIn) ? clsIn : null;
    if (!name) return res.status(400).json({ error: 'A name is required.' });
    if (!cls) return res.status(400).json({ error: 'Choose a class.' });
    let color = Number(req.body?.color);
    if (!Number.isFinite(color)) { // derive a hue from the name when none is picked
      color = 0;
      for (const ch of name) color = (color * 31 + ch.charCodeAt(0)) % 360;
    }
    color = Math.abs(Math.floor(color)) % 360;
    const player = store.createPlayer(name, color, cls);
    const s = newSession('register', null);
    pending.get(s.id).playerId = player.id;
    res.json({
      session: s.id,
      publicKey: {
        challenge: s.challenge,
        rp: { id: cfg.rpId, name: 'Bot-Free World' },
        user: { id: b64uEncode(Buffer.from(String(player.id))), name, displayName: name },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        attestation: 'none',
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        timeout: 120_000,
      },
    });
  });

  app.post('/auth/register/finish', (req, res) => {
    const s = takeSession(req.body?.session, 'register');
    if (!s) return res.status(400).json({ error: 'Registration session expired — try again.' });
    let parsed;
    try {
      parsed = wa.parseAttestation(
        b64uDecode(req.body?.response?.attestationObject || ''),
        b64uDecode(req.body?.response?.clientDataJSON || ''),
        { challenge: s.challenge, rpId: cfg.rpId, origins: cfg.origins }
      );
    } catch {
      return res.status(400).json({ error: 'That passkey could not be verified.' });
    }
    const credId = b64uEncode(parsed.credId);
    if (store.getCredential(credId)) return res.status(409).json({ error: 'That passkey is already registered.' });
    store.addCredential({ id: credId, playerId: s.playerId, jwk: parsed.jwk, signCount: parsed.signCount });
    // A fresh registration walks straight into the Vale on a ticket.
    res.json({ credId, playerId: s.playerId, ticket: mintTicket(s.playerId) });
  });

  // Enter: prove presence with the passkey, receive a single-use ticket.
  app.post('/auth/enter/start', (req, res) => {
    const credId = String(req.body?.credId || '');
    if (!store.getCredential(credId)) return res.status(404).json({ error: 'Unknown passkey — register first.' });
    const s = newSession('enter', credId);
    res.json({ session: s.id, publicKey: getOptions(s, credId) });
  });

  app.post('/auth/enter/finish', (req, res) => {
    const s = takeSession(req.body?.session, 'enter');
    if (!s) return res.status(400).json({ error: 'Sign-in session expired — try again.' });
    const who = checkAssertion(s.credId, req.body?.response, s.challenge);
    if (!who) return res.status(401).json({ error: 'Sign-in failed.' });
    res.json({ ticket: mintTicket(who.playerId) });
  });

  // Author console: same passkey ceremony, but the credential ID must be
  // the author's (AUTHOR_CREDENTIAL_IDS in .env). A game ticket never
  // opens it, and an ordinary player's passkey never will either.
  app.post('/auth/author/start', (req, res) => {
    const credId = String(req.body?.credId || '');
    if (!store.getCredential(credId)) return res.status(404).json({ error: 'Unknown passkey.' });
    const s = newSession('author', credId);
    res.json({ session: s.id, publicKey: getOptions(s, credId) });
  });

  app.post('/auth/author/finish', (req, res) => {
    const s = takeSession(req.body?.session, 'author');
    if (!s) return res.status(400).json({ error: 'Session expired — try again.' });
    const who = checkAssertion(s.credId, req.body?.response, s.challenge);
    if (!who) return res.status(401).json({ error: 'Sign-in failed.' });
    if (!cfg.authorCredIds.includes(who.credId)) {
      return res.status(403).json({ error: 'That passkey belongs to a player, not the author.' });
    }
    const token = b64uEncode(crypto.randomBytes(24));
    authorTokens.set(token, { credId: who.credId, exp: Date.now() + 30 * 60_000 });
    res.json({ token });
  });

  function requireAuthor(req, res, next) {
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const rec = authorTokens.get(token);
    if (!rec || Date.now() > rec.exp) return res.status(401).json({ error: 'Author sign-in required.' });
    next();
  }
  const adView = (a) => ({ id: a.id, by: a.player_name, text: a.text, status: a.status, submitted_at: a.submitted_at, run_until: a.run_until });

  app.get('/author/api/list', requireAuthor, (req, res) => {
    res.json({ pending: store.pendingAds().map(adView), ads: store.recentAds().map(adView) });
  });

  app.post('/author/api/decide', requireAuthor, (req, res) => {
    const ad = store.getAd(Number(req.body?.id));
    if (!ad) return res.status(404).json({ error: 'No such submission.' });
    if (ad.status !== 'pending') return res.status(409).json({ error: 'Already decided.' });
    const now = Date.now();
    if (req.body?.action === 'approve') {
      res.json({ ad: adView(store.decideAd(ad.id, 'approved', now, now + AD_RUN_MS)) });
    } else if (req.body?.action === 'reject') {
      res.json({ ad: adView(store.decideAd(ad.id, 'rejected', now, null)) });
    } else {
      res.status(400).json({ error: 'action must be approve or reject.' });
    }
  });

  app.use(express.static(publicDir, { index: false }));

  // -- WebSocket layer -------------------------------------------------------
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let ticket = null;
    try { ticket = new URL(req.url, 'http://localhost').searchParams.get('ticket'); } catch { /* refused below */ }
    const rec = ticket ? tickets.get(ticket) : null;
    if (rec) tickets.delete(ticket); // single-use: consumed either way
    if (!rec || Date.now() > rec.exp) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => attachPlayer(ws, rec.playerId));
  });

  function attachPlayer(ws, playerId) {
    const row = store.getPlayer(playerId);
    if (!row) { ws.close(); return; }
    const old = players.get(playerId);
    if (old) { try { old.ws.terminate(); } catch { /* already gone */ } }
    const pos = spawnPoint();
    const hs = store.homesteadByOwner(playerId);
    const p = {
      id: playerId, name: row.name, color: row.color, cls: row.class,
      level: row.level, xp: row.xp, renown: row.renown,
      weaponTier: row.weapon_tier, armorTier: row.armor_tier, acorns: row.acorns,
      x: pos.x + 0.5, y: pos.y + 0.5, face: { x: 0, y: 1 }, hp: 0,
      input: { x: 0, y: 0 }, lastMvAt: Date.now(),
      atkCdUntil: 0, actCdUntil: 0, pickCdUntil: 0,
      seed: 'sapling', seeds: store.seedsOf(playerId),
      carry: false, plotId: hs ? hs.plot_id : -1, ws,
    };
    p.hp = maxHp(p);
    players.set(playerId, p);
    ws.send(JSON.stringify({ t: 'w', id: playerId, map: terrain.str, pl: PLOT_ANCHORS }));
    ws.on('message', (data) => onMessage(p, data));
    ws.on('close', () => { if (players.get(playerId) === p) players.delete(playerId); pulses.delete(playerId); });
    ws.on('error', () => { /* close follows */ });
  }

  function onMessage(p, data) {
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    const now = Date.now();
    if (msg.t === 'mv') {
      // An input vector: analog from a joystick, digital from keys.
      // The server clamps its magnitude and integrates it each tick;
      // the client re-sends on change and as a light heartbeat.
      let dx = Number(msg.x) || 0, dy = Number(msg.y) || 0;
      const m = Math.hypot(dx, dy);
      if (m > 1) { dx /= m; dy /= m; }
      p.input.x = dx; p.input.y = dy;
      p.lastMvAt = now;
      if (dx || dy) p.face = { x: dx, y: dy };
    } else if (msg.t === 'hit') {
      strike(p, now);
    } else if (msg.t === 'act') {
      doAct(p, now);
    } else if (msg.t === 'seed') {
      if (PLANT_TYPES.includes(msg.pt)) p.seed = msg.pt;
    } else if (msg.t === 'hname') {
      nameHome(p, msg.text);
    } else if (msg.t === 'board') {
      if (distToTile(p, BOARD_POS.x, BOARD_POS.y) <= 1.75) sendBoard(p);
      else sendNote(p, 'The notice board stands at the village green.');
    } else if (msg.t === 'ad') {
      submitAd(p, msg.text);
    } else if (msg.t === 'pulse') {
      answerPulse(p, msg);
    }
  }

  // -- combat -----------------------------------------------------------------
  function strike(p, now) {
    if (now < p.atkCdUntil) return;
    p.atkCdUntil = now + 350;
    // Reach is a real distance; the facing arc is preferred, but a
    // monster at your elbow can be struck whichever way you face.
    let target = null, bestScore = Infinity;
    for (const m of monsters) {
      if (m.deadUntil > now) continue;
      const dx = m.x - p.x, dy = m.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d > 1.55) continue;
      const dot = d > 0.01 ? (dx * p.face.x + dy * p.face.y) / d : 1;
      if (dot < 0.1 && d > 0.95) continue; // behind you, and not point-blank
      const score = d - (dot > 0.5 ? 0.45 : 0);
      if (score < bestScore) { bestScore = score; target = m; }
    }
    if (!target) return;
    const spec = MONSTER_KINDS[target.kind];
    target.hp -= Math.max(1, effAtk(p) - spec.def);
    if (target.hp > 0) return;
    // Slain: light standing, a chance at better gear, a slow return.
    // hp stays at/below zero while dead; tickMonsters restores it when
    // the respawn moment arrives (at the fresh position chosen here).
    target.deadUntil = now + spec.respawnMs;
    const pos = monsterSpawnPos(target.kind);
    if (pos) { target.x = pos.x + 0.5; target.y = pos.y + 0.5; target.home = pos; }
    awardStanding(p, spec.xp, now);
    const cls = CLASSES[p.cls];
    // A nuisance driven off sometimes drops a seed it was carrying —
    // the wilds provide, for those who walk them.
    if (spec.seedDrop && Math.random() < spec.seedDrop * cls.luck) {
      const type = spec.seedType || PLANT_TYPES[Math.floor(Math.random() * PLANT_TYPES.length)];
      const n = target.kind === 3 ? 2 : 1;
      p.seeds[type] = store.addSeed(p.id, type, n);
      sendNote(p, `The ${spec.name} dropped ${n > 1 ? `${n} ${SEED_NOUN[type][1]}` : SEED_NEED[type]}.`);
    }
    if (Math.random() < spec.drop * cls.luck) {
      let tier = 1;
      const upgradeP = cls.luck > 1 ? 0.5 : 0.35;
      while (tier < spec.maxTier && Math.random() < upgradeP) tier++;
      if (Math.random() < 0.5) { if (tier > p.weaponTier) { p.weaponTier = tier; persist(p); } }
      else if (tier > p.armorTier) { p.armorTier = tier; persist(p); }
    }
  }

  // -- interacting with the place ----------------------------------------------
  // One resolver answers both "what does Use do here?" (doAct) and
  // "what should the prompt bar promise?" (the state feed), so the
  // promise and the deed can never drift apart. Ranges are float
  // distances from where collision actually stops the actor.
  function plotAction(p, plotId, tx, ty, now) {
    const hs = store.homesteadByPlot(plotId);
    const planting = store.plantingAt(tx, ty);
    if (!hs) {
      if (store.homesteadByOwner(p.id)) {
        return { kind: 'note', label: 'Not your ground', note: 'You already keep a homestead — one home per soul in the Vale.' };
      }
      return { kind: 'claim', label: 'Claim this plot' };
    }
    if (hs.owner_id === p.id) {
      if (planting) {
        const stage = stageOf(planting, now);
        if (stage >= 2) return { kind: 'harvest', label: 'Harvest your ' + planting.type };
        if (now - planting.last_watered_at >= cfg.waterCooldownMs) return { kind: 'water', label: 'Water your planting' };
        return { kind: 'note', label: stage === 0 ? 'A seed, sleeping' : 'Still growing', note: stage === 0 ? 'A seed, sleeping in the soil.' : 'A sprout, reaching up. Not ready yet.' };
      }
      if (store.countPlantings(plotId) >= MAX_PLANTS_PER_PLOT) {
        return { kind: 'note', label: 'This plot is full', note: 'This plot is full — harvest something first.' };
      }
      if (p.seeds[p.seed] <= 0) {
        return {
          kind: 'note', label: `Plant ${PLANT_LABEL[p.seed]} — needs ${SEED_NEED[p.seed]}`,
          note: `No ${SEED_NOUN[p.seed][1]} in your pouch. ${SEED_WHERE[p.seed]} Nothing grows from nothing.`,
        };
      }
      return { kind: 'plant', label: 'Plant ' + PLANT_LABEL[p.seed] };
    }
    // A neighbor's plot: watering is the kindness the Vale remembers.
    if (planting) {
      if (now - planting.last_watered_at >= cfg.waterCooldownMs) return { kind: 'water', label: 'Water the garden' };
      return { kind: 'note', label: 'Watered not long ago', note: 'It was watered not long ago.' };
    }
    const owner = store.getPlayer(hs.owner_id);
    return {
      kind: 'note', label: `${owner ? owner.name : 'A neighbor'}’s homestead`,
      note: `This is ${owner ? owner.name : 'a neighbor'}’s homestead${hs.home_name ? ` — “${hs.home_name}”` : ''}.`,
    };
  }

  function currentAction(p, now) {
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    if (distToTile(p, BOARD_POS.x, BOARD_POS.y) <= 1.75) return { kind: 'board', label: 'Read the notice board' };
    const fn = forageNodeNear(p, now);
    if (fn) return { kind: 'forage', label: FORAGE[fn.type].verb, node: fn };
    const plotId = plotIdAt(tx, ty);
    if (plotId >= 0) return plotAction(p, plotId, tx, ty, now);
    if (p.carry && nearTileType(p, 'N', 1.8)) return { kind: 'site', label: 'Lay the bundle at the barn' };
    if (p.carry && nearTileType(p, 'M', 1.8)) {
      return { kind: 'note', label: 'Arms full', note: 'Your arms are full already — carry that bundle to the barn site.' };
    }
    if (!p.carry && nearTileType(p, 'M', 1.8)) return { kind: 'pile', label: 'Lift a bundle from the pile' };
    if (nearTileType(p, 'N', 1.8)) {
      return {
        kind: 'note', label: 'The barn site',
        note: project.done_at
          ? 'The harvest barn stands complete. The plaque by the door names its builders.'
          : 'The barn rises here, bundle by bundle — fetch one from the material pile.',
      };
    }
    if (nearTileType(p, 'n', 1.8)) {
      return { kind: 'note', label: 'The harvest barn', note: 'The harvest barn stands complete. The plaque by the door names its builders.' };
    }
    return null;
  }

  function doAct(p, now) {
    if (now < p.actCdUntil) return;
    p.actCdUntil = now + 250;
    const a = currentAction(p, now);
    if (!a) return sendNote(p, 'Nothing asks for your hands here. Plots, the board, and the barn works answer to Use.');
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    switch (a.kind) {
      case 'board': return sendBoard(p);
      case 'forage': {
        const node = a.node;
        if (!node || (forageReady.get(node.x + ',' + node.y) ?? 0) > now) return;
        const n = 1 + (Math.random() < 0.35 * CLASSES[p.cls].luck ? 1 : 0);
        forageReady.set(node.x + ',' + node.y, now + cfg.forageRegrowMs[node.type]);
        p.seeds[node.type] = store.addSeed(p.id, node.type, n);
        awardStanding(p, 3, now);
        return sendNote(p, `You gather ${n} ${SEED_NOUN[node.type][n > 1 ? 1 : 0]} from the ${FORAGE[node.type].label}.`);
      }
      case 'claim': {
        const plotId = plotIdAt(tx, ty);
        store.claimPlot(plotId, p.id);
        p.plotId = plotId;
        return sendNote(p, 'This plot is yours. Name it from the panel; plant with Use; it grows while you are away.');
      }
      case 'plant': {
        const plotId = plotIdAt(tx, ty);
        if (!store.takeSeed(p.id, p.seed)) {
          return sendNote(p, `No ${SEED_NOUN[p.seed][1]} in your pouch. ${SEED_WHERE[p.seed]} Nothing grows from nothing.`);
        }
        p.seeds = store.seedsOf(p.id);
        store.addPlanting(plotId, tx, ty, p.seed, now);
        awardStanding(p, 10, now);
        return sendNote(p, 'Planted. It grows on real days, even while you are gone.');
      }
      case 'harvest': {
        const planting = store.plantingAt(tx, ty);
        if (planting) return harvest(p, planting, now);
        return;
      }
      case 'water': {
        const planting = store.plantingAt(tx, ty);
        if (!planting) return;
        const hs = store.homesteadByPlot(plotIdAt(tx, ty));
        store.waterPlanting(planting.id, cfg.waterBonusMs, now);
        if (hs && hs.owner_id !== p.id) {
          awardStanding(p, 8, now);
          return sendNote(p, 'You water a neighbor’s planting. A small kindness, remembered.');
        }
        return sendNote(p, 'Watered. It will grow the faster for it.');
      }
      case 'pile': return actPile(p);
      case 'site': return actSite(p, now);
      default: return sendNote(p, a.note || 'Nothing asks for your hands here.');
    }
  }

  function harvest(p, planting, now) {
    const y = HARVEST[planting.type] || HARVEST.garden;
    store.removePlanting(planting.id);
    for (let i = 0; i < y.acorns; i++) store.addAcorn(p.id);
    p.acorns += y.acorns;
    awardStanding(p, y.standing, now);
    sendNote(p, y.acorns > 0 ? `Harvested, and gathered ${y.acorns} golden acorns for the storehouse.` : 'Harvested. Some yield is measured in standing, not acorns.');
  }

  function actPile(p) {
    if (p.carry) return sendNote(p, 'Your arms are full already — carry that bundle to the barn site.');
    p.carry = true;
    sendNote(p, 'You heft a bundle of timber and stone. Carry it to the barn site, just east.');
  }

  function actSite(p, now) {
    if (project.done_at) return sendNote(p, 'The harvest barn stands complete. The plaque by the door names its builders.');
    if (!p.carry) return sendNote(p, 'The barn rises here, bundle by bundle — fetch one from the material pile.');
    p.carry = false;
    project = store.addProjectTrip(project.id, p.id);
    awardStanding(p, 10, now);
    if (project.progress >= project.goal) {
      store.completeProject(project.id, now);
      project = store.project(PROJECT.key, cfg.projectGoal);
      applyBarn();
      const mapMsg = JSON.stringify({ t: 'map', map: terrain.str });
      for (const q of players.values()) if (q.ws.readyState === 1) q.ws.send(mapMsg);
      sendNote(p, 'The last bundle is in — the harvest barn stands!');
    } else {
      sendNote(p, `Bundle laid. The barn is ${project.progress} of ${project.goal} bundles along.`);
    }
  }

  function nameHome(p, text) {
    const hs = store.homesteadByOwner(p.id);
    if (!hs) return sendNote(p, 'Claim a plot first — stand on empty tilled soil and press Use.');
    if (plotIdAt(Math.floor(p.x), Math.floor(p.y)) !== hs.plot_id) return sendNote(p, 'Stand on your own plot to name your home.');
    const name = cleanText(text).slice(0, 24);
    if (!name) return sendNote(p, 'A home name needs at least a word or two.');
    store.setHomeName(hs.plot_id, name);
    sendNote(p, `Your home is “${name}” now.`);
  }

  // -- notice board ---------------------------------------------------------------
  function sendBoard(p) {
    const ads = store.liveAds(Date.now()).map((a) => ({ text: a.text, by: a.player_name }));
    if (p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'board', ads }));
  }
  function submitAd(p, text) {
    const reply = (t2) => { if (p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'admsg', text: t2 })); };
    const t = cleanText(text);
    if (!t || t.length > 140) return reply('Notices run from a word to 140 characters.');
    if (URL_RE.test(t)) return reply('Notices are words only — no links, ever.');
    if (store.pendingAdCount(p.id) >= 3) return reply('Three of your notices already await the author.');
    store.addAd(p.id, p.name, t, Date.now());
    reply('Thank you. Your notice is with the author, who approves each one by hand before it appears.');
  }

  // -- the presence pulse ------------------------------------------------------------
  function answerPulse(p, msg) {
    const rec = pulses.get(p.id);
    if (!rec) return;
    const credId = store.credIdForPlayer(p.id);
    if (!credId) return;
    const cred = store.getCredential(credId);
    let out;
    try {
      out = wa.verifyAssertion(
        { jwk: cred.jwk, signCount: cred.sign_count },
        {
          challenge: rec.challenge, rpId: cfg.rpId, origins: cfg.origins,
          authData: b64uDecode(msg.auth || ''),
          clientDataJSON: b64uDecode(msg.cdj || ''),
          signature: b64uDecode(msg.sig || ''),
        }
      );
    } catch {
      return; // unanswered in the eyes of the world; the deadline removes them
    }
    store.setSignCount(credId, out.signCount);
    pulses.delete(p.id);
  }

  function firePulse(p, now) {
    const challenge = crypto.randomBytes(32);
    pulses.set(p.id, { challenge, deadline: now + cfg.pulseTimeoutMs });
    p.ws.send(JSON.stringify({ t: 'pulse', pid: p.id, challenge: b64uEncode(challenge) }));
  }

  // -- simulation tick ------------------------------------------------------------------
  function moveMonsterAxis(m, dx, dy, r, now) {
    const nx = m.x + dx, ny = m.y + dy;
    const tx = Math.floor(nx), ty = Math.floor(ny);
    if (m.kind === 3 && !inNook(tx, ty)) return; // the troll keeps to its nook
    if (m.kind !== 3 && inNook(tx, ty)) return; // …and nothing else enters it
    if (canStand(nx, ny, r, true, now)) { m.x = nx; m.y = ny; }
  }

  function tickMonsters(now) {
    const dt = TICK_MS / 1000;
    for (const m of monsters) {
      if (m.deadUntil > now) continue;
      if (m.hp <= 0) { m.hp = m.maxHp; m.deadUntil = 0; } // respawn restores
      const spec = MONSTER_KINDS[m.kind];
      // Contact damage, on a per-monster cooldown.
      if (now >= m.biteCdUntil) {
        for (const p of players.values()) {
          const dx = p.x - m.x, dy = p.y - m.y;
          if (dx * dx + dy * dy > 1.3 * 1.3) continue;
          p.hp -= Math.max(1, spec.atk - effDef(p));
          m.biteCdUntil = now + 1000;
          if (p.hp <= 0) {
            const s = spawnPoint();
            p.x = s.x + 0.5; p.y = s.y + 0.5; p.hp = maxHp(p); p.carry = false;
            p.input.x = 0; p.input.y = 0;
          }
          break;
        }
      }
      if (now < m.moveCdUntil) continue; // a hold placed by tests or spawn
      // Chase a nearby player a little; otherwise wander slowly. The
      // troll never leaves its nook, and nothing but players may
      // cross the fellowship gate (canStand enforces both).
      let target = null, bestD = Infinity;
      for (const p of players.values()) {
        const d = Math.hypot(p.x - m.x, p.y - m.y);
        if (d <= spec.aggro && d < bestD) { bestD = d; target = p; }
      }
      let vx = 0, vy = 0;
      if (target) {
        if (bestD > 0.85) { vx = (target.x - m.x) / bestD * spec.spd; vy = (target.y - m.y) / bestD * spec.spd; }
      } else {
        if (now >= m.wanderUntil) {
          m.wanderUntil = now + 1500 + Math.random() * 2500;
          if (Math.random() < 0.35) { m.wdx = 0; m.wdy = 0; }
          else {
            const a = Math.random() * Math.PI * 2;
            m.wdx = Math.cos(a); m.wdy = Math.sin(a);
          }
        }
        vx = m.wdx * spec.spd * 0.45;
        vy = m.wdy * spec.spd * 0.45;
        // A wanderer that has drifted to the green's edge turns back:
        // nothing camps the place where the fallen wake.
        const away = Math.max(Math.abs(m.x - (VILLAGE.x + 0.5)), Math.abs(m.y - (VILLAGE.y + 0.5)));
        if (away <= 3.5) {
          const dx = m.x - (VILLAGE.x + 0.5), dy = m.y - (VILLAGE.y + 0.5);
          const L = Math.hypot(dx, dy) || 1;
          vx = (dx / L) * spec.spd * 0.45; vy = (dy / L) * spec.spd * 0.45;
        }
      }
      if (vx || vy) {
        const r = m.kind === 3 ? 0.45 : 0.3;
        moveMonsterAxis(m, vx * dt, 0, r, now);
        moveMonsterAxis(m, 0, vy * dt, r, now);
        m.fx = vx; m.fy = vy;
      }
    }
  }

  function tickPlayers(now) {
    const dt = TICK_MS / 1000;
    for (const p of players.values()) {
      if (now - p.lastMvAt > 2500) { p.input.x = 0; p.input.y = 0; } // a lost client stops walking
      const ix = p.input.x, iy = p.input.y;
      if (!ix && !iy) continue;
      const spd = CLASSES[p.cls].speed;
      slideMove(p, ix * spd, iy * spd, dt, ACTOR_R, false, now);
    }
  }

  function tickGate(now) {
    const occ = STONES.map((s) => {
      for (const p of players.values()) if (Math.floor(p.x) === s.x && Math.floor(p.y) === s.y) return p.id;
      return null;
    });
    gate.stones = occ.map((v) => (v ? 1 : 0));
    if (occ[0] && occ[1] && occ[0] !== occ[1]) {
      if (!gate.bothSince) gate.bothSince = now;
      if (now - gate.bothSince >= cfg.gateHoldMs) gate.openUntil = now + cfg.gateOpenMs;
    } else {
      gate.bothSince = 0;
    }
  }

  function tickOrchard(now) {
    for (const p of players.values()) {
      if (now < p.pickCdUntil) continue;
      for (const t of orchardTiles) {
        const key = t.x + ',' + t.y;
        if ((ripeAt.get(key) ?? Infinity) > now) continue;
        const dx = t.x + 0.5 - p.x, dy = t.y + 0.5 - p.y;
        if (dx * dx + dy * dy > 1.7 * 1.7) continue;
        ripeAt.set(key, now + cfg.ripenMs);
        p.acorns = store.addAcorn(p.id);
        p.pickCdUntil = now + 800;
        break;
      }
    }
  }

  let lbCache = { at: 0, rows: [] };
  let contribCache = { at: 0, names: [] };
  function buildState(now) {
    if (now - lbCache.at > 2000) lbCache = { at: now, rows: store.top(8).map((r) => [r.name, r.renown]) };
    if (now - contribCache.at > 2000) {
      contribCache = { at: now, names: store.contributors(project.id).map((c) => c.name).slice(0, 12) };
    }
    const plantings = store.allPlantings();
    const byPlot = new Map();
    for (const pl of plantings) {
      if (!byPlot.has(pl.plot_id)) byPlot.set(pl.plot_id, []);
      byPlot.get(pl.plot_id).push([pl.x, pl.y, PLANT_TYPES.indexOf(pl.type), stageOf(pl, now)]);
    }
    const hs = store.allHomesteads().map((h) => [h.plot_id, h.owner_name, h.home_name, byPlot.get(h.plot_id) || []]);
    const ripe = [];
    for (const t of orchardTiles) if ((ripeAt.get(t.x + ',' + t.y) ?? Infinity) <= now) ripe.push([t.x, t.y]);
    const r2 = (v) => Math.round(v * 100) / 100;
    const ps = [], ms = [];
    for (const p of players.values()) ps.push([p.id, p.name, p.color, r2(p.x), r2(p.y), p.level, Math.max(0, Math.ceil((p.hp / maxHp(p)) * 100)), faceIdxOf(p.face.x, p.face.y)]);
    monsters.forEach((m, i) => { if (m.deadUntil <= now) ms.push([i, m.kind, r2(m.x), r2(m.y), Math.ceil((m.hp / m.maxHp) * 100)]); });
    const fg = forageNodes.map((n) => [n.x, n.y, FORAGE_TYPES.indexOf(n.type), (forageReady.get(n.x + ',' + n.y) ?? 0) <= now ? 1 : 0]);
    return {
      t: 's', ps, ms, or: ripe, fg, lb: lbCache.rows, gt: now < gate.openUntil ? 1 : 0,
      st: gate.stones || [0, 0], hs,
      pr: { p: project.progress, g: project.goal, d: project.done_at ? 1 : 0, by: contribCache.names },
    };
  }

  const tickTimer = setInterval(() => {
    const now = Date.now();
    // Pulse deadlines: miss one and you are removed — presence is the game.
    for (const [pid, rec] of [...pulses]) {
      if (now > rec.deadline) {
        const p = players.get(pid);
        pulses.delete(pid);
        if (p) { players.delete(pid); try { p.ws.close(); } catch { /* gone */ } }
      }
    }
    tickMonsters(now);
    tickGate(now);
    tickOrchard(now);
    tickPlayers(now);
    const base = buildState(now);
    // Area of interest: each player receives only the folk, monsters,
    // and forage within ~24 tiles of where they stand. The world's
    // shared facts — standings, homesteads, the village work, the
    // orchard's ripening — still flow to everyone, whole.
    const AOI_R2 = 24 * 24;
    for (const p of players.values()) {
      if (p.ws.readyState !== 1) continue;
      const act = currentAction(p, now);
      const near = (arr, xi, yi, off) => arr.filter((e) => {
        const dx = e[xi] + off - p.x, dy = e[yi] + off - p.y;
        return dx * dx + dy * dy <= AOI_R2;
      });
      p.ws.send(JSON.stringify({
        ...base,
        ps: near(base.ps, 3, 4, 0),
        ms: near(base.ms, 2, 3, 0),
        fg: near(base.fg, 0, 1, 0.5),
        me: {
          hp: Math.max(0, p.hp), max: maxHp(p), lv: p.level, xp: p.xp, xn: xpNeed(p.level),
          rn: p.renown, ac: p.acorns, w: p.weaponTier, a: p.armorTier, cls: p.cls,
          plot: p.plotId, carry: p.carry ? 1 : 0,
          sd: [p.seeds.sapling, p.seeds.garden, p.seeds.flowers],
          prompt: act ? [act.kind, act.label] : null,
        },
      }));
    }
  }, TICK_MS);

  const pulseTimer = setInterval(() => {
    const now = Date.now();
    for (const p of players.values()) if (p.ws.readyState === 1 && !pulses.has(p.id)) firePulse(p, now);
  }, cfg.pulseIntervalMs);

  function close() {
    clearInterval(tickTimer);
    clearInterval(pulseTimer);
    for (const p of players.values()) { try { p.ws.terminate(); } catch { /* gone */ } }
    try { server.closeAllConnections?.(); } catch { /* older node */ }
    return new Promise((resolve) => { server.close(() => { try { store.close(); } catch { /* already closed */ } resolve(); }); });
  }

  return {
    app, server, store, close,
    listen: (...args) => server.listen(...args),
    internals: {
      players, monsters, gate, pulses, tickets, pending, terrain, tileAt, passable,
      maxHp, effAtk, effDef, stageOf, plotIdAt, orchardTiles, ripeAt,
      forageNodes, forageReady,
      project: () => project,
    },
  };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const handle = createServer({
    dbPath: process.env.DB_PATH || './bot_free_world.db',
    rpId: process.env.RP_ID || 'localhost',
    origins: (process.env.ORIGIN || `http://localhost:${port},http://127.0.0.1:${port}`).split(',').map((s) => s.trim()).filter(Boolean),
    pulseIntervalMs: Number(process.env.PULSE_INTERVAL_MS || PULSE_INTERVAL_MS),
    pulseTimeoutMs: Number(process.env.PULSE_TIMEOUT_MS || PULSE_TIMEOUT_MS),
    growMs: Number(process.env.GROW_MS || 30 * 3600_000),
    ripenMs: Number(process.env.ORCHARD_RIPEN_MS || 15 * 60_000),
    authorCredIds: (process.env.AUTHOR_CREDENTIAL_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  });
  handle.server.listen(port, () => {
    console.log(`bot_free_world listening on http://localhost:${port} (rpId=${process.env.RP_ID || 'localhost'})`);
  });
}

module.exports = {
  createServer, generateTerrain, CLASSES, WEAPONS, ARMOR, MONSTER_KINDS,
  PLANT_TYPES, FORAGE, FORAGE_TYPES, STONES, GATE_TILE, PLOT_ANCHORS, WORLD_W, WORLD_H,
  FLOOR, VILLAGE, PLOT_W, PLOT_H,
  TICKET_TTL_MS, PULSE_INTERVAL_MS, PULSE_TIMEOUT_MS,
};

'use strict';
// bot_free_world — a small, slow MMO: a vale that remembers you.
//
// One Node process: Express serves a single-file client, JSON auth
// endpoints live under /auth/*, and the game runs over one WebSocket,
// server-authoritative at 10 Hz. State that must survive restarts lives
// in SQLite (better-sqlite3); sessions, tickets and challenges are
// in-memory only. The one written exception is the refresh bridge:
// a hash of each hero's resume token, kept in SQLite and disclosed
// on /privacy — the token itself is never stored anywhere.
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
// Daniel's law (Dec 31, 2026), amended by his item 51 (Jan 1,
// 2027): attacks are directional — a blow lands only on what
// stands in the arc the striker faces, within reach. Nothing
// behind the striker is hit at honest distance. But the two
// sides no longer mirror: a hero's swing is the generous one
// (his arm adds a quarter-tile to every weapon's reach, and his
// arc runs ±70°), while a beast's bite is the stingy one (±60°,
// and it must be nearly on you — 1.05 tiles — to land). And at
// point-blank, inside half a tile where bodies grapple and a
// direction has no meaning, a hit is a hit for both sides:
// facing or no facing. The client's drawn sweep covers the
// hero's cone exactly, so what a player sees is what the
// server judges.
const ARC_DOT = 0.5; // cos(60°): the half-angle of a beast's bite
const HERO_ARC_DOT = 0.342; // cos(70°): the half-angle of a hero's swing
const HERO_REACH_BONUS = 0.25; // the hero's arm, added to every melee reach
const BITE_RANGE = 1.05; // a beast must be nearly on you to bite you
const POINT_BLANK = 0.55; // inside this, a hit is a hit — no facing asked
const TICKET_TTL_MS = 60_000; // entry tickets: single-use, 60 seconds
const CHALLENGE_TTL_MS = 5 * 60_000; // register/enter/author ceremonies
const PULSE_INTERVAL_MS = 5 * 60_000; // presence pulse cadence (default 5 min)
const PULSE_TIMEOUT_MS = 30_000; // answer the pulse within 30 s or leave
// The pulse never interrupts a fight (Daniel, Dec 31, 2026: "don't
// force a verification when a user is in danger"). While the server's
// own combat simulation sees a hero in danger — a blow dealt or taken
// within PULSE_DANGER_MS, or a hostile monster engaged with them —
// the asking waits, reconsidered every PULSE_RECHECK_MS, and lands
// the moment they are safe. The wait is capped: past
// PULSE_DEFER_CAP_MS the pulse issues regardless, so danger can
// delay the proof of presence but never become a way to dodge it.
// All of this is scheduling state in memory only; nothing is stored.
const PULSE_DANGER_MS = 20_000; // combat this recent means "in danger"
const PULSE_RECHECK_MS = 15_000; // how often a held-back pulse is reconsidered
const PULSE_DEFER_CAP_MS = 3 * 60_000; // the longest a pulse may be held back
// The refresh bridge (Daniel, Dec 31, 2026): a refreshed page should
// keep its hero in the game. After the entry ceremony the server
// issues a resume token; the client keeps it in sessionStorage (it
// dies with the tab) and the server keeps only its SHA-256 hash,
// bound to the hero and their passkey. The bridge's whole life is
// the pulse cycle it spans: it expires at the next pulse's answer
// deadline plus this much grace. It can never extend trust past
// the pulse cadence — a resumed session inherits the ORIGINAL
// moment its next proof falls due, and if that moment has passed,
// the asking happens the moment it rejoins.
const RESUME_GRACE_MS = 60_000; // grace past the pulse deadline before the bridge lapses
const GATE_HOLD_MS = 3_000; // both stones held this long…
const GATE_OPEN_MS = 15_000; // …opens the way this long
// Sponsored notices run FOR GOOD once paid (Daniel's ruling,
// Dec 31, 2026): one payment, no expiry. There is no run-length
// constant anymore because there is no run length.

// ---------------------------------------------------------------------------
// The Darkness (see DARKNESS-DESIGN.md). Two laws govern everything
// below: the light is LENT, never owned — no light-points, no radiance
// levels, nothing that makes an older hero's light stronger; and the
// Return is hope, not a progress bar — the Stone of the Promise has
// no mechanic attached, ever. The Darkness governs SIGHT only: it
// never damages anyone and never makes a monster stronger.
// ---------------------------------------------------------------------------
const DARK_TICK_MS = 2_000; // the darkness breathes on its own slow clock
const RING_R = 5.5; // the light a hero carries, in tiles (Euclidean)
const RING_R_STAR = 6.5; // a Star-reader's ring runs a little wider — a tool, not a rank
const PRESENCE_LIGHT_MS = 20 * 60_000; // ground you stand on stays lit a while after you pass
const KILL_LIGHT_MS = 3 * 3600_000; // ground won in a fight stays lit for hours
const ALPHA_PEACE_MS = 24 * 3600_000; // a fallen alpha buys its country a day of peace
const HEART_R = 9.5; // a town's heart — green, board, chest, barn — is always lit
const ERODE_PER_TICK = 90_000; // a monster standing in lit country pulls this much light down
const WELL_PER_TICK = 10_000; // lair country drinks light on its own — fastest of all
const CREEP_PER_TICK = 4_000; // dark edges eat slowly into lit country
// The Stone of the Promise: west of the fellowship stones, on the
// hollow road every hero walks to the gate. Words only — no counter,
// no meter, nothing to complete. It is the world's hope, stated.
const STONE_POS = { x: 48, y: 14 };
const STONE_TEXT = 'The Stone of the Promise. Cut deep into the grey rock, and kept clean by unknown hands: “The Light One will return, and banish all shadow.”';
// Wardrobe key in the ps feed: a hero's look follows their CLASS
// (the redesign retired kits; slot 11 of the ps entry carries the
// class index, and the client paints the class's wardrobe from it).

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
// ---------------------------------------------------------------------------
// Phase C: gear is a catalog of named things, each with its own stats.
// The class redesign (Daniel, Dec 31, 2026) settled its law:
//
//   HEFT. Every piece has a heft — Light, Medium, Heavy — and every
//   class a native heft (Warden Heavy, Wayfarer Medium, Lorekeeper
//   and Gardener Light). At or below your native heft a thing serves
//   at full effect; one step above, at 70%; two steps, at 45% —
//   weapon damage and armor protection alike, the pack showing the
//   effective number plainly. Universal gear NEVER refuses a hand.
//
//   EXCLUSIVES. One weapon and one armor per class carry a mark
//   (`only`): no other class may bear them at all, and the refusal
//   names the mark. In their own class's hands they serve at full
//   effect whatever their heft. They are found only in the world's
//   finest places — alpha drops and notable caches — and they are
//   the ONLY gear that may ride the community chest as a gift.
//
// The wire carries def indices, so ORDER HERE IS A WIRE FORMAT —
// append, never reorder. (The old tier names survive as defs of
// their own, so the migration in the store hands every hero the
// named blade their tier always meant.)
// ---------------------------------------------------------------------------
const WEAPON_DEFS = [
  { id: 'hedge-knife',        name: 'Hedge Knife',        kind: 'blade',   dmg: 0,  cd: 350, reach: 1.55, heft: 'light' },
  { id: 'woodmans-hatchet',    name: "Woodman's Hatchet",  kind: 'hatchet', dmg: 2,  cd: 280, reach: 1.45, heft: 'light' },
  { id: 'vale-longknife',      name: 'Vale Longknife',     kind: 'blade',   dmg: 3,  cd: 330, reach: 1.6,  heft: 'medium' },
  { id: 'huntsmans-blade',     name: "Huntsman's Blade",   kind: 'blade',   dmg: 4,  cd: 340, reach: 1.6,  heft: 'medium' },
  { id: 'shepherds-crook',     name: "Shepherd's Crook",   kind: 'crook',   dmg: 3,  cd: 380, reach: 2.05, heft: 'light' },
  { id: 'thornwood-staff',     name: 'Thornwood Staff',    kind: 'staff',   dmg: 6,  cd: 520, reach: 1.85, heft: 'medium' },
  { id: 'bright-sword',        name: 'Bright Sword',       kind: 'blade',   dmg: 6,  cd: 360, reach: 1.65, heft: 'medium' },
  { id: 'wardens-broadsword',  name: "Warden's Broadsword", kind: 'blade',  dmg: 8,  cd: 480, reach: 1.7,  heft: 'heavy' },
  { id: 'star-forged-blade',   name: 'Star-forged Blade',  kind: 'blade',   dmg: 10, cd: 400, reach: 1.7,  heft: 'heavy' },
  { id: 'sling',               name: 'Sling',              kind: 'sling',   dmg: 2,  cd: 450, range: 6,  ranged: true, ammo: null,    heft: 'light' },
  { id: 'short-bow',           name: 'Short Bow',          kind: 'bow',     dmg: 5,  cd: 550, range: 8,  ranged: true, ammo: 'arrow', heft: 'medium' },
  { id: 'long-bow',            name: 'Long Bow',           kind: 'longbow', dmg: 8,  cd: 800, range: 11, ranged: true, ammo: 'arrow', heft: 'medium' },
  // The exclusives — one weapon per calling, marked and unmistakable.
  { id: 'the-iron-pot',       name: 'The Iron Pot',       kind: 'pot',     dmg: 9,  cd: 430, reach: 1.5,  heft: 'medium', only: 'gardener', daze: 0.3, dazeMs: 1600 },
  { id: 'oathkeeper',         name: 'Oathkeeper',         kind: 'blade',   dmg: 11, cd: 460, reach: 1.75, heft: 'heavy',  only: 'warden' },
  { id: 'farshot',            name: 'Farshot',            kind: 'longbow', dmg: 9,  cd: 750, range: 13, ranged: true, ammo: 'arrow', heft: 'medium', only: 'wayfarer' },
  { id: 'starwood-staff',     name: 'The Starwood Staff', kind: 'staff',   dmg: 9,  cd: 500, reach: 1.95, heft: 'medium', only: 'lorekeeper' },
  // The wider world (final phase, items I): more steel and cloth in
  // the same envelope — nothing universal passes the old ceilings,
  // and the exclusives above stay the treasure.
  { id: 'coppice-bill',       name: 'Coppice Bill',       kind: 'hatchet', dmg: 2,  cd: 260, reach: 1.45, heft: 'light' },
  { id: 'reaping-sickle',     name: 'Reaping Sickle',     kind: 'sickle',  dmg: 3,  cd: 300, reach: 1.5,  heft: 'light' },
  { id: 'herdsman-sling',     name: "Herdsman's Sling",   kind: 'sling',   dmg: 3,  cd: 420, range: 7,  ranged: true, ammo: null,    heft: 'light' },
  { id: 'rowan-wand',         name: 'Rowan Wand',         kind: 'staff',   dmg: 4,  cd: 460, reach: 1.7,  heft: 'light' },
  { id: 'barrow-dagger',      name: 'Barrow Dagger',      kind: 'blade',   dmg: 4,  cd: 300, reach: 1.45, heft: 'light' },
  { id: 'foresters-axe',      name: "Forester's Axe",     kind: 'hatchet', dmg: 6,  cd: 420, reach: 1.55, heft: 'medium' },
  { id: 'militia-spear',      name: 'Militia Spear',      kind: 'spear',   dmg: 5,  cd: 430, reach: 2.3,  heft: 'medium' },
  { id: 'pilgrims-staff',     name: "Pilgrim's Staff",    kind: 'staff',   dmg: 5,  cd: 480, reach: 2.0,  heft: 'medium' },
  { id: 'fen-bow',            name: 'Fen Bow',            kind: 'bow',     dmg: 6,  cd: 520, range: 9,  ranged: true, ammo: 'arrow', heft: 'medium' },
  { id: 'rangers-blade',      name: "Ranger's Blade",     kind: 'blade',   dmg: 7,  cd: 350, reach: 1.65, heft: 'medium' },
  { id: 'executioners-axe',   name: "Executioner's Axe",  kind: 'hatchet', dmg: 9,  cd: 560, reach: 1.6,  heft: 'heavy' },
  { id: 'blackwood-maul',     name: 'Blackwood Maul',     kind: 'hatchet', dmg: 9,  cd: 600, reach: 1.55, heft: 'heavy' },
  { id: 'starfall-spear',     name: 'Starfall Spear',     kind: 'spear',   dmg: 9,  cd: 500, reach: 2.4,  heft: 'heavy' },
  { id: 'hollow-greatbow',    name: 'Greatbow of the Hollow', kind: 'longbow', dmg: 10, cd: 900, range: 12, ranged: true, ammo: 'arrow', heft: 'heavy' },
];
const ARMOR_DEFS = [
  { id: 'cloth-coat',       name: 'Cloth Coat',        def: 0, spd: 0,     heft: 'light' },
  { id: 'leather-jerkin',   name: 'Leather Jerkin',    def: 2, spd: 0,     heft: 'light' },
  { id: 'padded-gambeson',  name: 'Padded Gambeson',   def: 3, spd: 0,     heft: 'medium' },
  { id: 'lorekeepers-robe', name: "Lorekeeper's Robe", def: 1, spd: 0,     heft: 'light', lore: true },
  { id: 'ring-mail',        name: 'Ring Mail',         def: 4, spd: -0.25, heft: 'heavy' },
  { id: 'star-silver-mail', name: 'Star-silver Mail',  def: 7, spd: -0.35, heft: 'heavy' },
  // The exclusives — one armor per calling.
  { id: 'hearthkeepers-apron', name: "Hearthkeeper's Apron", def: 5, spd: 0,     heft: 'light', only: 'gardener' },
  { id: 'oathworn-mail',       name: 'The Oathworn Mail',    def: 8, spd: -0.35, heft: 'heavy', only: 'warden' },
  { id: 'the-weathercloak',    name: 'The Weathercloak',     def: 4, spd: 0.15,  heft: 'light', only: 'wayfarer' },
  { id: 'chroniclers-robe',    name: "The Chronicler's Robe", def: 3, spd: 0,    heft: 'light', only: 'lorekeeper', lore: true },
  // The wider world (final phase, items I): the empty first rung
  // filled, the lonely medium tier given company, and one dark old
  // mail to tie Star-silver — at a heavier price in pace.
  { id: 'quilted-coat',       name: 'Quilted Coat',          def: 1, spd: 0,     heft: 'light' },
  { id: 'pilgrims-weave',     name: "Pilgrim's Weave",       def: 2, spd: 0,     heft: 'light', lore: true },
  { id: 'wolfhide-mantle',    name: 'Wolfhide Mantle',       def: 3, spd: 0.10,  heft: 'light' },
  { id: 'thornweave-shawl',   name: 'Thornweave Shawl',      def: 2, spd: 0.05,  heft: 'light' },
  { id: 'boiled-leather',     name: 'Boiled-Leather Cuirass', def: 4, spd: -0.10, heft: 'medium' },
  { id: 'road-brigandine',    name: 'Brigandine of the Road', def: 5, spd: -0.15, heft: 'medium' },
  { id: 'ironwood-plate',     name: 'Ironwood Plate',        def: 6, spd: -0.30, heft: 'heavy' },
  { id: 'barrow-kings-mail',  name: "Barrow King's Mail",    def: 7, spd: -0.40, heft: 'heavy' },
];
const WEAPON_BY_ID = Object.fromEntries(WEAPON_DEFS.map((d, i) => [d.id, { ...d, idx: i }]));
const ARMOR_BY_ID = Object.fromEntries(ARMOR_DEFS.map((d, i) => [d.id, { ...d, idx: i }]));
const FISTS = { id: 'bare-hands', name: 'Bare Hands', kind: 'blade', dmg: 0, cd: 420, reach: 1.35, heft: 'light', idx: -1 };
const NO_ARMOR = { id: 'no-armor', name: 'No Armor', def: 0, spd: 0, heft: 'light', idx: -1 };
const CLASS_FULL = { wayfarer: 'Wayfarer', lorekeeper: 'Lorekeeper', warden: 'Warden', gardener: 'Gardener' };
// The heft law, in one place: how much of a thing's strength serves
// a given class. Exclusives serve their own class fully and no one
// else at all (mayBear refuses them before this is ever asked).
const HEFT_ORDER = { light: 0, medium: 1, heavy: 2 };
const NATIVE_HEFT = { warden: 'heavy', wayfarer: 'medium', lorekeeper: 'light', gardener: 'light' };
const HEFT_FRACTIONS = [1, 0.7, 0.45]; // at/below native · one step above · two steps above
function heftFraction(def, cls) {
  if (!def) return 1;
  if (def.only) return def.only === cls ? 1 : 0;
  const steps = (HEFT_ORDER[def.heft] ?? 0) - (HEFT_ORDER[NATIVE_HEFT[cls]] ?? 0);
  return steps <= 0 ? 1 : HEFT_FRACTIONS[Math.min(steps, 2)];
}
const isExclusive = (def) => !!(def && def.only);
const EXCLUSIVE_IDS = [...WEAPON_DEFS, ...ARMOR_DEFS].filter((d) => d.only).map((d) => d.id);
// The law, stated the way the Vale states it.
const lawOf = (def) => (def.only ? CLASS_FULL[def.only] + ' only' : 'Any class may bear it');
const mayBear = (def, cls) => !def.only || def.only === cls;

// Boons (the class redesign, Daniel, Dec 31, 2026): kits are gone —
// a hero's type is their CLASS alone, and at levels 2, 3, and 4 the
// panel offers one of two boons FROM THE CLASS, each pair drawing one
// gift from each of the class's two old kit lines, so both lives a
// calling used to hold live on in its choices. Kit names survive as
// boon names where they were already boons. Boons are permanent, and
// every boon ever earnable stays defined in ALL_BOONS below: a hero
// who earned one under the old law keeps its effect forever (fxOf
// reads the archive, never the offer tables).
// Boons are built from one shared vocabulary of effects:
//   road (path speed) · speed · forage (yield) · luck (drops) · water
//   (watering strength) · haste (swing cooldown) · bow (range) ·
//   deter (monster aggro) · placexp (standing from place-actions) ·
//   chest (giving standing) · cache (notable/lair finds) · orchard
//   (fruit yield) · lore (standing from plaques) · ward (defense) ·
//   ring (a wider carried light — Star-Sight's tool, as the
//   Star-reader's ring was before it)
// Item 60 (Daniel, Jan 1, 2027) — the honesty ledger, kept true:
// nine of these keys are WIRED (road, speed, haste, bow, luck,
// water, cache, ward, ring — each has a consumer in the tick or
// the deeds). Six were NOT: deter, forage, orchard, lore, chest,
// and placexp (read only inside awardStanding when place=true,
// which no call site passes) had no consumer anywhere.
// Item 69 (Daniel, Jan 1, 2027) — his ruling on the ledger:
// every boon that did nothing is REMOVED (31 of them; the
// eight mixed boons kept their working parts and shed the
// silent keys, which changed no effect, the keys being dead).
// Every boon in the book now does everything its spec claims.
// specOfBoon keeps its confession line as a guard: if a silent
// key ever creeps back into a boon, the spec will say so.
const B = (id, name, desc, fx) => ({ id, name, desc, fx });
const ALL_BOONS = [
  // -- the Pathfinder line (Wayfarer) --
  B('roadwise', 'Roadwise', 'Swifter on every path and bridge.', { road: 0.3 }),
  B('long-strides', 'Long Strides', 'A longer, easier stride everywhere.', { speed: 0.3 }),
  B('wayfinders-eye', "Wayfinder's Eye", 'Hidden caches give up more to you.', { cache: 0.5 }),
  B('master-of-roads', 'Master of Roads', 'Roads are rivers, and you swim them.', { road: 0.5, speed: 0.2 }),
  // -- the Wildbow line (Wayfarer) --
  B('sure-shot', 'Sure Shot', 'Your arrows fly farther.', { bow: 2 }),
  B('long-draw', 'Long Draw', 'A draw to the ear — and farther still.', { bow: 3 }),
  B('hunters-luck', "Hunter's Luck", 'What falls to you falls richer.', { luck: 0.35 }),
  B('starshot', 'Starshot', 'Shots that seem to fall from the stars.', { bow: 4 }),
  B('quick-loose', 'Quick Loose', 'Your hands are quicker at every weapon.', { haste: 0.2 }),
  // -- the Oath of Thorns line (Warden) --
  B('briar-swing', 'Briar Swing', 'A quicker, thornier swing.', { haste: 0.15 }),
  B('bramblehide', 'Bramblehide', 'Your hide turns blows like bramble.', { ward: 1 }),
  B('thornwall', 'Thornwall', 'You are the hedge that holds.', { ward: 2 }),
  B('the-hedge-holds', 'The Hedge Holds', 'Nothing gets through the hedge.', { ward: 3 }),
  B('wrath-of-thorns', 'Wrath of Thorns', 'Thorns answer quickly.', { haste: 0.25 }),
  // -- the Oath of Roads line (Warden) --
  B('patrol-step', 'Patrol Step', 'The patrol pace, swift on roads.', { road: 0.3 }),
  B('bane-of-wilds', 'Bane of the Wilds', 'The wilds drop more for their bane.', { luck: 0.3 }),
  B('roadwarden', 'Roadwarden', 'Every road in the Vale knows your boots.', { road: 0.45 }),
  B('monsters-bane', "Monster's Bane", 'A quicker sword against the wilds.', { haste: 0.15 }),
  B('the-long-patrol', 'The Long Patrol', 'Roads swift, trouble slow.', { road: 0.5 }),
  B('roads-end', "Road's End", 'Even the patrol carries a bow at the end.', { bow: 2 }),
  // -- the Chronicler line (Lorekeeper) --
  // -- the Star-reader line (Lorekeeper) --
  B('star-sight', 'Star-Sight', 'Caches shine a little brighter for you — and your light reaches a little farther.', { cache: 0.5, ring: 1 }),
  B('far-places', 'Far Places', 'Your stride eats distance.', { speed: 0.25 }),
  B('cache-finder', 'Cache-Finder', 'What was left for finders, you find fuller.', { cache: 1 }),
  B('reader-of-signs', 'Reader of Signs', 'Signs, stones, and caches all open to you.', { cache: 1 }),
  B('the-far-road', 'The Far Road', 'Roads run kindly under you.', { road: 0.4 }),
  // -- the Orchard-keeper line (Gardener) --
  B('acorn-luck', 'Acorn Luck', 'Luck, of the acorn kind.', { luck: 0.3 }),
  B('patient-hands', 'Patient Hands', 'Your watering sinks deeper.', { water: 0.5 }),
  // -- the Herbalist line (Gardener) --
  B('seed-sense', 'Seed Sense', 'You find more, of everything green.', { luck: 0.2 }),
  B('kind-water', 'Kind Water', 'Your watering is a kindness that counts double-deep.', { water: 0.75 }),
  // -- the high rungs (added Dec 31, 2026, when the ladder grew to
  // ten): the upper years of every calling, where cultivation —
  // gardening, giving, fellowship, tending — stands beside the
  // martial gifts, and the last pair names the elder outright.
  // -- Wayfarer, the high road --
  B('open-road-fellowship', 'Open-Road Fellowship', 'Companions of the road find more, together.', { luck: 0.3 }),
  B('first-light-arrows', 'First-Light Arrows', 'Arrows loosed at dawn fly true and far.', { bow: 3, cache: 0.5 }),
  B('elder-of-the-roads', 'Elder of the Roads', 'Every road in the world knows your name.', { road: 0.6, speed: 0.2 }),
  B('the-road-provides', 'The Road Provides', 'Caches and country both open to the old traveller.', { cache: 1 }),
  // -- Warden, the high watch --
  B('gatekeeper', 'Gatekeeper', 'You hold the gate, and trouble thinks twice.', { ward: 2 }),
  B('shield-of-the-town', 'Shield of the Town', 'The town stands behind your shield.', { ward: 3 }),
  B('the-hedge-everlasting', 'The Hedge Everlasting', 'The hedge you keep does not wither.', { ward: 4, haste: 0.15 }),
  B('elder-of-the-watch', 'Elder of the Watch', 'Roads swift, trouble slow, as ever.', { road: 0.5 }),
  // -- Lorekeeper, the high record --
  B('lantern-keeper', 'Lantern Keeper', 'Your light reaches farther over tended ground.', { ring: 1, cache: 0.5 }),
  B('star-elder', 'Star Elder', 'The old stars open their caches to you.', { cache: 1, ring: 1 }),
  // -- Gardener, the high beds --
  B('deep-roots', 'Deep Roots', 'Your watering sinks to the deep roots.', { water: 1 }),
  B('the-tending-hand', 'The Tending Hand', 'What your hand tends, teaches — deeply.', { water: 1 }),
  // -- the long ladder (item 61): levels 11–50, forty pairs a
  // class, built ONLY from the nine wired keys of item 60's
  // ledger, world-life first. Generated once by
  // scripts/gen-ladder-boons.mjs and kept here as plain data.
  B('gardener-patient-rows', 'Patient Rows', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.5 }),
  B('gardener-strong-paths', 'Strong Paths', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.2 }),
  B('gardener-quiet-beds', 'Quiet Beds', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.5 }),
  B('gardener-sure-lanes', 'Sure Lanes', 'The old paths carry you kindly. So the garden teaches.', { road: 0.3 }),
  B('gardener-deep-orchards', 'Deep Orchards', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.3 }),
  B('gardener-calm-steps', 'Calm Steps', 'You stand like a hedge in weather. So the garden teaches.', { ward: 1 }),
  B('gardener-generous-gardens', 'Generous Gardens', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.75 }),
  B('gardener-bright-hands', 'Bright Hands', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.1 }),
  B('gardener-steady-furrows', 'Steady Furrows', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.75 }),
  B('gardener-warm-shoulders', 'Warm Shoulders', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.25 }),
  B('gardener-long-seeds', 'Long Seeds', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.35 }),
  B('gardener-true-eyes', 'True Eyes', 'The old paths carry you kindly. So the garden teaches.', { road: 0.4 }),
  B('gardener-kind-branches', 'Kind Branches', 'Your watering runs deep and lasts. So the garden teaches.', { water: 1 }),
  B('gardener-stout-lanterns', 'Stout Lanterns', 'You stand like a hedge in weather. So the garden teaches.', { ward: 2 }),
  B('gardener-faithful-waters', 'Faithful Waters', 'Hidden things open fuller to you. So the garden teaches.', { cache: 1 }),
  B('gardener-gentle-gates', 'Gentle Gates', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.15 }),
  B('gardener-patient-borders', 'Patient Borders', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.5 }),
  B('gardener-strong-hedges', 'Strong Hedges', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.2 }),
  B('gardener-quiet-seasons', 'Quiet Seasons', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.5 }),
  B('gardener-sure-roads', 'Sure Roads', 'The old paths carry you kindly. So the garden teaches.', { road: 0.3 }),
  B('gardener-quiet-rows', 'Quiet Rows', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.3 }),
  B('gardener-sure-paths', 'Sure Paths', 'You stand like a hedge in weather. So the garden teaches.', { ward: 1 }),
  B('gardener-deep-beds', 'Deep Beds', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.75 }),
  B('gardener-calm-lanes', 'Calm Lanes', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.1 }),
  B('gardener-generous-orchards', 'Generous Orchards', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.75 }),
  B('gardener-bright-steps', 'Bright Steps', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.25 }),
  B('gardener-steady-gardens', 'Steady Gardens', 'Your light reaches the far edge of the path. So the garden teaches.', { ring: 1, cache: 0.5 }),
  B('gardener-warm-hands', 'Warm Hands', 'The old paths carry you kindly. So the garden teaches.', { road: 0.4 }),
  B('gardener-long-furrows', 'Long Furrows', 'Your watering runs deep and lasts. So the garden teaches.', { water: 1 }),
  B('gardener-true-shoulders', 'True Shoulders', 'You stand like a hedge in weather. So the garden teaches.', { ward: 2 }),
  B('gardener-kind-seeds', 'Kind Seeds', 'Hidden things open fuller to you. So the garden teaches.', { cache: 1 }),
  B('gardener-stout-eyes', 'Stout Eyes', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.15 }),
  B('gardener-faithful-branches', 'Faithful Branches', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.5 }),
  B('gardener-gentle-lanterns', 'Gentle Lanterns', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.2 }),
  B('gardener-patient-waters', 'Patient Waters', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.5 }),
  B('gardener-strong-gates', 'Strong Gates', 'The old paths carry you kindly. So the garden teaches.', { road: 0.3 }),
  B('gardener-quiet-borders', 'Quiet Borders', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.3 }),
  B('gardener-sure-hedges', 'Sure Hedges', 'You stand like a hedge in weather. So the garden teaches.', { ward: 1 }),
  B('gardener-deep-seasons', 'Deep Seasons', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.75 }),
  B('gardener-calm-roads', 'Calm Roads', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.1 }),
  B('gardener-deep-rows', 'Deep Rows', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.75 }),
  B('gardener-calm-paths', 'Calm Paths', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.25 }),
  B('gardener-generous-beds', 'Generous Beds', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.35 }),
  B('gardener-bright-lanes', 'Bright Lanes', 'The old paths carry you kindly. So the garden teaches.', { road: 0.4 }),
  B('gardener-steady-orchards', 'Steady Orchards', 'Your watering runs deep and lasts. So the garden teaches.', { water: 1 }),
  B('gardener-warm-steps', 'Warm Steps', 'You stand like a hedge in weather. So the garden teaches.', { ward: 2 }),
  B('gardener-long-gardens', 'Long Gardens', 'Hidden things open fuller to you. So the garden teaches.', { cache: 1 }),
  B('gardener-true-hands', 'True Hands', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.15 }),
  B('gardener-kind-furrows', 'Kind Furrows', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.5 }),
  B('gardener-stout-shoulders', 'Stout Shoulders', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.2 }),
  B('gardener-faithful-seeds', 'Faithful Seeds', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.5 }),
  B('gardener-gentle-eyes', 'Gentle Eyes', 'The old paths carry you kindly. So the garden teaches.', { road: 0.3 }),
  B('gardener-patient-branches', 'Patient Branches', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.3 }),
  B('gardener-strong-lanterns', 'Strong Lanterns', 'You stand like a hedge in weather. So the garden teaches.', { ward: 1 }),
  B('gardener-quiet-waters', 'Quiet Waters', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.75 }),
  B('gardener-sure-gates', 'Sure Gates', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.1 }),
  B('gardener-deep-borders', 'Deep Borders', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.75 }),
  B('gardener-calm-hedges', 'Calm Hedges', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.25 }),
  B('gardener-generous-seasons', 'Generous Seasons', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.35 }),
  B('gardener-bright-roads', 'Bright Roads', 'The old paths carry you kindly. So the garden teaches.', { road: 0.4 }),
  B('gardener-generous-rows', 'Generous Rows', 'Your watering runs deep and lasts. So the garden teaches.', { water: 1 }),
  B('gardener-bright-paths', 'Bright Paths', 'You stand like a hedge in weather. So the garden teaches.', { ward: 2 }),
  B('gardener-steady-beds', 'Steady Beds', 'Hidden things open fuller to you. So the garden teaches.', { cache: 1 }),
  B('gardener-warm-lanes', 'Warm Lanes', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.15 }),
  B('gardener-long-orchards', 'Long Orchards', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.5 }),
  B('gardener-true-steps', 'True Steps', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.2 }),
  B('gardener-kind-gardens', 'Kind Gardens', 'Your light reaches the far edge of the path. So the garden teaches.', { ring: 1, cache: 0.5 }),
  B('gardener-stout-hands', 'Stout Hands', 'The old paths carry you kindly. So the garden teaches.', { road: 0.3 }),
  B('gardener-faithful-furrows', 'Faithful Furrows', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.3 }),
  B('gardener-gentle-shoulders', 'Gentle Shoulders', 'You stand like a hedge in weather. So the garden teaches.', { ward: 1 }),
  B('gardener-patient-seeds', 'Patient Seeds', 'Your watering runs deep and lasts. So the garden teaches.', { water: 0.75 }),
  B('gardener-strong-eyes', 'Strong Eyes', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.1 }),
  B('gardener-quiet-branches', 'Quiet Branches', 'Hidden things open fuller to you. So the garden teaches.', { cache: 0.75 }),
  B('gardener-sure-lanterns', 'Sure Lanterns', 'Your stride settles in, long and easy. So the garden teaches.', { speed: 0.25 }),
  B('gardener-deep-waters', 'Deep Waters', 'The Vale’s small chances lean your way. So the garden teaches.', { luck: 0.35 }),
  B('gardener-calm-gates', 'Calm Gates', 'The old paths carry you kindly. So the garden teaches.', { road: 0.4 }),
  B('gardener-generous-borders', 'Generous Borders', 'Your watering runs deep and lasts. So the garden teaches.', { water: 1 }),
  B('gardener-bright-hedges', 'Bright Hedges', 'You stand like a hedge in weather. So the garden teaches.', { ward: 2 }),
  B('gardener-steady-seasons', 'Steady Seasons', 'Hidden things open fuller to you. So the garden teaches.', { cache: 1 }),
  B('gardener-warm-roads', 'Warm Roads', 'Your hands are quicker at their work. So the garden teaches.', { haste: 0.15 }),
  B('wayfarer-patient-roads', 'Patient Roads', 'The old paths carry you kindly. So the road teaches.', { road: 0.3 }),
  B('wayfarer-strong-shots', 'Strong Shots', 'Your shot reaches the far mark. So the road teaches.', { bow: 1 }),
  B('wayfarer-quiet-paths', 'Quiet Paths', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.5 }),
  B('wayfarer-sure-strides', 'Sure Strides', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.1 }),
  B('wayfarer-far-lanes', 'Far Lanes', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.2 }),
  B('wayfarer-calm-steps', 'Calm Steps', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.3 }),
  B('wayfarer-generous-crossings', 'Generous Crossings', 'The old paths carry you kindly. So the road teaches.', { road: 0.4 }),
  B('wayfarer-bright-hands', 'Bright Hands', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-steady-bridges', 'Steady Bridges', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.75 }),
  B('wayfarer-warm-shoulders', 'Warm Shoulders', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.15 }),
  B('wayfarer-long-milestones', 'Long Milestones', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.25 }),
  B('wayfarer-true-eyes', 'True Eyes', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.35 }),
  B('wayfarer-kind-borders', 'Kind Borders', 'The old paths carry you kindly. So the road teaches.', { road: 0.5 }),
  B('wayfarer-stout-lanterns', 'Stout Lanterns', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-faithful-horizons', 'Faithful Horizons', 'Hidden things open fuller to you. So the road teaches.', { cache: 1 }),
  B('wayfarer-gentle-marks', 'Gentle Marks', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.2 }),
  B('wayfarer-patient-fordings', 'Patient Fordings', 'The old paths carry you kindly. So the road teaches.', { road: 0.3 }),
  B('wayfarer-strong-hedges', 'Strong Hedges', 'Your shot reaches the far mark. So the road teaches.', { bow: 1 }),
  B('wayfarer-quiet-highways', 'Quiet Highways', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.5 }),
  B('wayfarer-sure-trails', 'Sure Trails', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.1 }),
  B('wayfarer-quiet-roads', 'Quiet Roads', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.2 }),
  B('wayfarer-sure-shots', 'Sure Shots', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.3 }),
  B('wayfarer-far-paths', 'Far Paths', 'The old paths carry you kindly. So the road teaches.', { road: 0.4 }),
  B('wayfarer-calm-strides', 'Calm Strides', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-generous-lanes', 'Generous Lanes', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.75 }),
  B('wayfarer-bright-steps', 'Bright Steps', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.15 }),
  B('wayfarer-steady-crossings', 'Steady Crossings', 'Your light reaches the far edge of the path. So the road teaches.', { ring: 1, cache: 0.5 }),
  B('wayfarer-warm-hands', 'Warm Hands', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.35 }),
  B('wayfarer-long-bridges', 'Long Bridges', 'The old paths carry you kindly. So the road teaches.', { road: 0.5 }),
  B('wayfarer-true-shoulders', 'True Shoulders', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-kind-milestones', 'Kind Milestones', 'Hidden things open fuller to you. So the road teaches.', { cache: 1 }),
  B('wayfarer-stout-eyes', 'Stout Eyes', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.2 }),
  B('wayfarer-faithful-borders', 'Faithful Borders', 'The old paths carry you kindly. So the road teaches.', { road: 0.3 }),
  B('wayfarer-gentle-lanterns', 'Gentle Lanterns', 'Your shot reaches the far mark. So the road teaches.', { bow: 1 }),
  B('wayfarer-patient-horizons', 'Patient Horizons', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.5 }),
  B('wayfarer-strong-marks', 'Strong Marks', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.1 }),
  B('wayfarer-quiet-fordings', 'Quiet Fordings', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.2 }),
  B('wayfarer-sure-hedges', 'Sure Hedges', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.3 }),
  B('wayfarer-far-highways', 'Far Highways', 'The old paths carry you kindly. So the road teaches.', { road: 0.4 }),
  B('wayfarer-calm-trails', 'Calm Trails', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-far-roads', 'Far Roads', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.75 }),
  B('wayfarer-calm-shots', 'Calm Shots', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.15 }),
  B('wayfarer-generous-paths', 'Generous Paths', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.25 }),
  B('wayfarer-bright-strides', 'Bright Strides', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.35 }),
  B('wayfarer-steady-lanes', 'Steady Lanes', 'The old paths carry you kindly. So the road teaches.', { road: 0.5 }),
  B('wayfarer-warm-steps', 'Warm Steps', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-long-crossings', 'Long Crossings', 'Hidden things open fuller to you. So the road teaches.', { cache: 1 }),
  B('wayfarer-true-hands', 'True Hands', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.2 }),
  B('wayfarer-kind-bridges', 'Kind Bridges', 'The old paths carry you kindly. So the road teaches.', { road: 0.3 }),
  B('wayfarer-stout-shoulders', 'Stout Shoulders', 'Your shot reaches the far mark. So the road teaches.', { bow: 1 }),
  B('wayfarer-faithful-milestones', 'Faithful Milestones', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.5 }),
  B('wayfarer-gentle-eyes', 'Gentle Eyes', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.1 }),
  B('wayfarer-patient-borders', 'Patient Borders', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.2 }),
  B('wayfarer-strong-lanterns', 'Strong Lanterns', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.3 }),
  B('wayfarer-quiet-horizons', 'Quiet Horizons', 'The old paths carry you kindly. So the road teaches.', { road: 0.4 }),
  B('wayfarer-sure-marks', 'Sure Marks', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-far-fordings', 'Far Fordings', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.75 }),
  B('wayfarer-calm-hedges', 'Calm Hedges', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.15 }),
  B('wayfarer-generous-highways', 'Generous Highways', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.25 }),
  B('wayfarer-bright-trails', 'Bright Trails', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.35 }),
  B('wayfarer-generous-roads', 'Generous Roads', 'The old paths carry you kindly. So the road teaches.', { road: 0.5 }),
  B('wayfarer-bright-shots', 'Bright Shots', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-steady-paths', 'Steady Paths', 'Hidden things open fuller to you. So the road teaches.', { cache: 1 }),
  B('wayfarer-warm-strides', 'Warm Strides', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.2 }),
  B('wayfarer-long-lanes', 'Long Lanes', 'The old paths carry you kindly. So the road teaches.', { road: 0.3 }),
  B('wayfarer-true-steps', 'True Steps', 'Your shot reaches the far mark. So the road teaches.', { bow: 1 }),
  B('wayfarer-kind-crossings', 'Kind Crossings', 'Your light reaches the far edge of the path. So the road teaches.', { ring: 1, cache: 0.5 }),
  B('wayfarer-stout-hands', 'Stout Hands', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.1 }),
  B('wayfarer-faithful-bridges', 'Faithful Bridges', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.2 }),
  B('wayfarer-gentle-shoulders', 'Gentle Shoulders', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.3 }),
  B('wayfarer-patient-milestones', 'Patient Milestones', 'The old paths carry you kindly. So the road teaches.', { road: 0.4 }),
  B('wayfarer-strong-eyes', 'Strong Eyes', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-quiet-borders', 'Quiet Borders', 'Hidden things open fuller to you. So the road teaches.', { cache: 0.75 }),
  B('wayfarer-sure-lanterns', 'Sure Lanterns', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.15 }),
  B('wayfarer-far-horizons', 'Far Horizons', 'Your stride settles in, long and easy. So the road teaches.', { speed: 0.25 }),
  B('wayfarer-calm-marks', 'Calm Marks', 'The Vale’s small chances lean your way. So the road teaches.', { luck: 0.35 }),
  B('wayfarer-generous-fordings', 'Generous Fordings', 'The old paths carry you kindly. So the road teaches.', { road: 0.5 }),
  B('wayfarer-bright-hedges', 'Bright Hedges', 'Your shot reaches the far mark. So the road teaches.', { bow: 2 }),
  B('wayfarer-steady-highways', 'Steady Highways', 'Hidden things open fuller to you. So the road teaches.', { cache: 1 }),
  B('wayfarer-warm-trails', 'Warm Trails', 'Your hands are quicker at their work. So the road teaches.', { haste: 0.2 }),
  B('warden-patient-hedges', 'Patient Hedges', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-strong-paths', 'Strong Paths', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.1 }),
  B('warden-quiet-watches', 'Quiet Watches', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.5 }),
  B('warden-sure-lanes', 'Sure Lanes', 'The old paths carry you kindly. So the watch teaches.', { road: 0.3 }),
  B('warden-deep-walls', 'Deep Walls', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.5 }),
  B('warden-calm-steps', 'Calm Steps', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.2 }),
  B('warden-generous-gates', 'Generous Gates', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-bright-hands', 'Bright Hands', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.15 }),
  B('warden-steady-borders', 'Steady Borders', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.75 }),
  B('warden-warm-shoulders', 'Warm Shoulders', 'The old paths carry you kindly. So the watch teaches.', { road: 0.4 }),
  B('warden-long-stands', 'Long Stands', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.75 }),
  B('warden-true-eyes', 'True Eyes', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.25 }),
  B('warden-kind-guards', 'Kind Guards', 'You stand like a hedge in weather. So the watch teaches.', { ward: 3 }),
  B('warden-stout-lanterns', 'Stout Lanterns', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.2 }),
  B('warden-faithful-posts', 'Faithful Posts', 'Hidden things open fuller to you. So the watch teaches.', { cache: 1 }),
  B('warden-gentle-blows', 'Gentle Blows', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-patient-lines', 'Patient Lines', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-strong-shields', 'Strong Shields', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.1 }),
  B('warden-quiet-towers', 'Quiet Towers', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.5 }),
  B('warden-sure-roads', 'Sure Roads', 'The old paths carry you kindly. So the watch teaches.', { road: 0.3 }),
  B('warden-quiet-hedges', 'Quiet Hedges', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.5 }),
  B('warden-sure-paths', 'Sure Paths', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.2 }),
  B('warden-deep-watches', 'Deep Watches', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-calm-lanes', 'Calm Lanes', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.15 }),
  B('warden-generous-walls', 'Generous Walls', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.75 }),
  B('warden-bright-steps', 'Bright Steps', 'The old paths carry you kindly. So the watch teaches.', { road: 0.4 }),
  B('warden-steady-gates', 'Steady Gates', 'Your light reaches the far edge of the path. So the watch teaches.', { ring: 1, cache: 0.5 }),
  B('warden-warm-hands', 'Warm Hands', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.25 }),
  B('warden-long-borders', 'Long Borders', 'You stand like a hedge in weather. So the watch teaches.', { ward: 3 }),
  B('warden-true-shoulders', 'True Shoulders', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.2 }),
  B('warden-kind-stands', 'Kind Stands', 'Hidden things open fuller to you. So the watch teaches.', { cache: 1 }),
  B('warden-stout-eyes', 'Stout Eyes', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-faithful-guards', 'Faithful Guards', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-gentle-lanterns', 'Gentle Lanterns', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.1 }),
  B('warden-patient-posts', 'Patient Posts', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.5 }),
  B('warden-strong-blows', 'Strong Blows', 'The old paths carry you kindly. So the watch teaches.', { road: 0.3 }),
  B('warden-quiet-lines', 'Quiet Lines', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.5 }),
  B('warden-sure-shields', 'Sure Shields', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.2 }),
  B('warden-deep-towers', 'Deep Towers', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-calm-roads', 'Calm Roads', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.15 }),
  B('warden-deep-hedges', 'Deep Hedges', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.75 }),
  B('warden-calm-paths', 'Calm Paths', 'The old paths carry you kindly. So the watch teaches.', { road: 0.4 }),
  B('warden-generous-watches', 'Generous Watches', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.75 }),
  B('warden-bright-lanes', 'Bright Lanes', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.25 }),
  B('warden-steady-walls', 'Steady Walls', 'You stand like a hedge in weather. So the watch teaches.', { ward: 3 }),
  B('warden-warm-steps', 'Warm Steps', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.2 }),
  B('warden-long-gates', 'Long Gates', 'Hidden things open fuller to you. So the watch teaches.', { cache: 1 }),
  B('warden-true-hands', 'True Hands', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-kind-borders', 'Kind Borders', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-stout-shoulders', 'Stout Shoulders', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.1 }),
  B('warden-faithful-stands', 'Faithful Stands', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.5 }),
  B('warden-gentle-eyes', 'Gentle Eyes', 'The old paths carry you kindly. So the watch teaches.', { road: 0.3 }),
  B('warden-patient-guards', 'Patient Guards', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.5 }),
  B('warden-strong-lanterns', 'Strong Lanterns', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.2 }),
  B('warden-quiet-posts', 'Quiet Posts', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-sure-blows', 'Sure Blows', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.15 }),
  B('warden-deep-lines', 'Deep Lines', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.75 }),
  B('warden-calm-shields', 'Calm Shields', 'The old paths carry you kindly. So the watch teaches.', { road: 0.4 }),
  B('warden-generous-towers', 'Generous Towers', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.75 }),
  B('warden-bright-roads', 'Bright Roads', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.25 }),
  B('warden-generous-hedges', 'Generous Hedges', 'You stand like a hedge in weather. So the watch teaches.', { ward: 3 }),
  B('warden-bright-paths', 'Bright Paths', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.2 }),
  B('warden-steady-watches', 'Steady Watches', 'Hidden things open fuller to you. So the watch teaches.', { cache: 1 }),
  B('warden-warm-lanes', 'Warm Lanes', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-long-walls', 'Long Walls', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-true-steps', 'True Steps', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.1 }),
  B('warden-kind-gates', 'Kind Gates', 'Your light reaches the far edge of the path. So the watch teaches.', { ring: 1, cache: 0.5 }),
  B('warden-stout-hands', 'Stout Hands', 'The old paths carry you kindly. So the watch teaches.', { road: 0.3 }),
  B('warden-faithful-borders', 'Faithful Borders', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.5 }),
  B('warden-gentle-shoulders', 'Gentle Shoulders', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.2 }),
  B('warden-patient-stands', 'Patient Stands', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('warden-strong-eyes', 'Strong Eyes', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.15 }),
  B('warden-quiet-guards', 'Quiet Guards', 'Hidden things open fuller to you. So the watch teaches.', { cache: 0.75 }),
  B('warden-sure-lanterns', 'Sure Lanterns', 'The old paths carry you kindly. So the watch teaches.', { road: 0.4 }),
  B('warden-deep-posts', 'Deep Posts', 'Your watering runs deep and lasts. So the watch teaches.', { water: 0.75 }),
  B('warden-calm-blows', 'Calm Blows', 'Your stride settles in, long and easy. So the watch teaches.', { speed: 0.25 }),
  B('warden-generous-lines', 'Generous Lines', 'You stand like a hedge in weather. So the watch teaches.', { ward: 3 }),
  B('warden-bright-shields', 'Bright Shields', 'Your hands are quicker at their work. So the watch teaches.', { haste: 0.2 }),
  B('warden-steady-towers', 'Steady Towers', 'Hidden things open fuller to you. So the watch teaches.', { cache: 1 }),
  B('warden-warm-roads', 'Warm Roads', 'You stand like a hedge in weather. So the watch teaches.', { ward: 2 }),
  B('lorekeeper-patient-records', 'Patient Records', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.5 }),
  B('lorekeeper-strong-paths', 'Strong Paths', 'Your shot reaches the far mark. So the record teaches.', { bow: 1 }),
  B('lorekeeper-quiet-pages', 'Quiet Pages', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.3 }),
  B('lorekeeper-sure-readings', 'Sure Readings', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.1 }),
  B('lorekeeper-deep-names', 'Deep Names', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.5 }),
  B('lorekeeper-calm-steps', 'Calm Steps', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.2 }),
  B('lorekeeper-generous-stories', 'Generous Stories', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.75 }),
  B('lorekeeper-bright-hands', 'Bright Hands', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-steady-verses', 'Steady Verses', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.35 }),
  B('lorekeeper-warm-marks', 'Warm Marks', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.15 }),
  B('lorekeeper-long-letters', 'Long Letters', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.75 }),
  B('lorekeeper-true-eyes', 'True Eyes', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.25 }),
  B('lorekeeper-kind-accounts', 'Kind Accounts', 'Hidden things open fuller to you. So the record teaches.', { cache: 1 }),
  B('lorekeeper-stout-lanterns', 'Stout Lanterns', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-faithful-memories', 'Faithful Memories', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.4 }),
  B('lorekeeper-gentle-gates', 'Gentle Gates', 'The old paths carry you kindly. So the record teaches.', { road: 0.3 }),
  B('lorekeeper-patient-witnesses', 'Patient Witnesses', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.5 }),
  B('lorekeeper-strong-signs', 'Strong Signs', 'Your shot reaches the far mark. So the record teaches.', { bow: 1 }),
  B('lorekeeper-quiet-chronicles', 'Quiet Chronicles', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.3 }),
  B('lorekeeper-sure-roads', 'Sure Roads', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.1 }),
  B('lorekeeper-quiet-records', 'Quiet Records', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.5 }),
  B('lorekeeper-sure-paths', 'Sure Paths', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.2 }),
  B('lorekeeper-deep-pages', 'Deep Pages', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.75 }),
  B('lorekeeper-calm-readings', 'Calm Readings', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-generous-names', 'Generous Names', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.35 }),
  B('lorekeeper-bright-steps', 'Bright Steps', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.15 }),
  B('lorekeeper-steady-stories', 'Steady Stories', 'Your light reaches the far edge of the path. So the record teaches.', { ring: 1, cache: 0.5 }),
  B('lorekeeper-warm-hands', 'Warm Hands', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.25 }),
  B('lorekeeper-long-verses', 'Long Verses', 'Hidden things open fuller to you. So the record teaches.', { cache: 1 }),
  B('lorekeeper-true-marks', 'True Marks', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-kind-letters', 'Kind Letters', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.4 }),
  B('lorekeeper-stout-eyes', 'Stout Eyes', 'The old paths carry you kindly. So the record teaches.', { road: 0.3 }),
  B('lorekeeper-faithful-accounts', 'Faithful Accounts', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.5 }),
  B('lorekeeper-gentle-lanterns', 'Gentle Lanterns', 'Your shot reaches the far mark. So the record teaches.', { bow: 1 }),
  B('lorekeeper-patient-memories', 'Patient Memories', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.3 }),
  B('lorekeeper-strong-gates', 'Strong Gates', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.1 }),
  B('lorekeeper-quiet-witnesses', 'Quiet Witnesses', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.5 }),
  B('lorekeeper-sure-signs', 'Sure Signs', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.2 }),
  B('lorekeeper-deep-chronicles', 'Deep Chronicles', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.75 }),
  B('lorekeeper-calm-roads', 'Calm Roads', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-deep-records', 'Deep Records', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.35 }),
  B('lorekeeper-calm-paths', 'Calm Paths', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.15 }),
  B('lorekeeper-generous-pages', 'Generous Pages', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.75 }),
  B('lorekeeper-bright-readings', 'Bright Readings', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.25 }),
  B('lorekeeper-steady-names', 'Steady Names', 'Hidden things open fuller to you. So the record teaches.', { cache: 1 }),
  B('lorekeeper-warm-steps', 'Warm Steps', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-long-stories', 'Long Stories', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.4 }),
  B('lorekeeper-true-hands', 'True Hands', 'The old paths carry you kindly. So the record teaches.', { road: 0.3 }),
  B('lorekeeper-kind-verses', 'Kind Verses', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.5 }),
  B('lorekeeper-stout-marks', 'Stout Marks', 'Your shot reaches the far mark. So the record teaches.', { bow: 1 }),
  B('lorekeeper-faithful-letters', 'Faithful Letters', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.3 }),
  B('lorekeeper-gentle-eyes', 'Gentle Eyes', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.1 }),
  B('lorekeeper-patient-accounts', 'Patient Accounts', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.5 }),
  B('lorekeeper-strong-lanterns', 'Strong Lanterns', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.2 }),
  B('lorekeeper-quiet-memories', 'Quiet Memories', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.75 }),
  B('lorekeeper-sure-gates', 'Sure Gates', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-deep-witnesses', 'Deep Witnesses', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.35 }),
  B('lorekeeper-calm-signs', 'Calm Signs', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.15 }),
  B('lorekeeper-generous-chronicles', 'Generous Chronicles', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.75 }),
  B('lorekeeper-bright-roads', 'Bright Roads', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.25 }),
  B('lorekeeper-generous-records', 'Generous Records', 'Hidden things open fuller to you. So the record teaches.', { cache: 1 }),
  B('lorekeeper-bright-paths', 'Bright Paths', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-steady-pages', 'Steady Pages', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.4 }),
  B('lorekeeper-warm-readings', 'Warm Readings', 'The old paths carry you kindly. So the record teaches.', { road: 0.3 }),
  B('lorekeeper-long-names', 'Long Names', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.5 }),
  B('lorekeeper-true-steps', 'True Steps', 'Your shot reaches the far mark. So the record teaches.', { bow: 1 }),
  B('lorekeeper-kind-stories', 'Kind Stories', 'Your light reaches the far edge of the path. So the record teaches.', { ring: 1, cache: 0.5 }),
  B('lorekeeper-stout-hands', 'Stout Hands', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.1 }),
  B('lorekeeper-faithful-verses', 'Faithful Verses', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.5 }),
  B('lorekeeper-gentle-marks', 'Gentle Marks', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.2 }),
  B('lorekeeper-patient-letters', 'Patient Letters', 'Hidden things open fuller to you. So the record teaches.', { cache: 0.75 }),
  B('lorekeeper-strong-eyes', 'Strong Eyes', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-quiet-accounts', 'Quiet Accounts', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.35 }),
  B('lorekeeper-sure-lanterns', 'Sure Lanterns', 'Your hands are quicker at their work. So the record teaches.', { haste: 0.15 }),
  B('lorekeeper-deep-memories', 'Deep Memories', 'Your watering runs deep and lasts. So the record teaches.', { water: 0.75 }),
  B('lorekeeper-calm-gates', 'Calm Gates', 'Your stride settles in, long and easy. So the record teaches.', { speed: 0.25 }),
  B('lorekeeper-generous-witnesses', 'Generous Witnesses', 'Hidden things open fuller to you. So the record teaches.', { cache: 1 }),
  B('lorekeeper-bright-signs', 'Bright Signs', 'Your shot reaches the far mark. So the record teaches.', { bow: 2 }),
  B('lorekeeper-steady-chronicles', 'Steady Chronicles', 'The Vale’s small chances lean your way. So the record teaches.', { luck: 0.4 }),
  B('lorekeeper-warm-roads', 'Warm Roads', 'The old paths carry you kindly. So the record teaches.', { road: 0.3 }),
];
const BOON_BY_ID = {};
for (const b of ALL_BOONS) BOON_BY_ID[b.id] = b;
// Item 60: every boon carries its mechanical truth in plain
// figures, generated from the code's own numbers — never
// paraphrased from the flavor. Working keys state their exact
// effect; unwired keys are named as not-yet-true, in the open.
const FX_SILENT = {
  deter: 'beasts noticing you later',
  forage: 'finding more when you forage',
  orchard: 'orchard trees yielding more',
  lore: 'standing from plaques and finds',
  chest: 'standing from gifts given at the chest',
  placexp: 'standing from planting and tending',
};
function specOfBoon(b) {
  const parts = [], silent = [];
  const pct = (v) => Math.round(v * 100);
  const num = (v) => String(Math.round(v * 100) / 100);
  for (const [k, v] of Object.entries(b.fx || {})) {
    switch (k) {
      case 'road': parts.push(`+${pct(v)}% speed while you walk a dirt path`); break;
      case 'speed': parts.push(`+${num(v)} tiles/sec movement speed everywhere`); break;
      case 'haste': parts.push(`weapon cooldown −${pct(v)}% — you swing again sooner`); break;
      case 'bow': parts.push(`+${v} tiles of range with ranged weapons`); break;
      case 'luck': parts.push(`luck +${pct(v)}% — beasts drop their goods and seeds more often for you`); break;
      case 'water': parts.push(`a deep watering lasts ${num(24 * (1 + v))} hours instead of 24 (the whole-garden watering is unchanged)`); break;
      case 'cache': parts.push(`a cache's gear chance rises from 35% to ${Math.round(35 * (1 + v))}% for you`); break;
      case 'ward': parts.push(`+${v} defense`); break;
      case 'ring': parts.push(`your carried light reaches 6.5 tiles instead of 5.5 (a second ring boon adds no more)`); break;
      default: if (FX_SILENT[k]) silent.push(FX_SILENT[k]);
    }
  }
  if (!parts.length && !silent.length) return 'In plain figures: no mechanical effect.';
  if (silent.length) {
    const named = silent.join('; ');
    return parts.length
      ? `In plain figures: ${parts.join('; ')}. One part of its song is not true yet — ${named}. The author has been told.`
      : `In plain figures: its song is not true yet — ${named}. The author has been told.`;
  }
  return `In plain figures: ${parts.join('; ')}.`;
}
// Item 70 (Daniel, Jan 1, 2027): the SHORT technical line —
// the same truth as specOfBoon, compressed to a glance, for
// the character panel where a hero's OWN boons live compactly.
// The full sentence keeps its homes: the level-up choice, the
// choosing note, and the guide appendix.
function specShortOfBoon(b) {
  const parts = [];
  const pct = (v) => Math.round(v * 100);
  const num = (v) => String(Math.round(v * 100) / 100);
  for (const [k, v] of Object.entries(b.fx || {})) {
    switch (k) {
      case 'road': parts.push(`roads +${pct(v)}%`); break;
      case 'speed': parts.push(`speed +${num(v)}`); break;
      case 'haste': parts.push(`swing −${pct(v)}%`); break;
      case 'bow': parts.push(`bow range +${v}`); break;
      case 'luck': parts.push(`luck +${pct(v)}%`); break;
      case 'water': parts.push(`deep drink ${num(24 * (1 + v))}h`); break;
      case 'cache': parts.push(`cache gear ${Math.round(35 * (1 + v))}%`); break;
      case 'ward': parts.push(`defense +${v}`); break;
      case 'ring': parts.push(`light 6.5`); break;
      default: break; // silent keys no longer exist in the book (item 69)
    }
  }
  return parts.length ? parts.join(' · ') : 'no mechanical effect';
}
// What each class is OFFERED at levels 2, 3, and 4 — one of two,
// chosen, permanent. Each pair marries the class's two old lines.
// Item 69 (Daniel, Jan 1, 2027): the silent boons are REMOVED
// — a pair that named one keeps the one; a pair that named two
// silent boons is an empty rung now, and the game says so
// plainly wherever the rung is presented (see pendingOffer).
const boonPair = (a, b) => [BOON_BY_ID[a], BOON_BY_ID[b]].filter(Boolean);
const BOONS = {
  wayfarer: [
    boonPair('roadwise', 'sure-shot'),
    boonPair('long-strides', 'long-draw'),
    boonPair('master-of-roads', 'starshot'),
    boonPair('trailcraft', 'fletcher'),
    boonPair('wayfinders-eye', 'hunters-luck'),
    boonPair('untroubled', 'quick-loose'),
    boonPair('roadside-generosity', 'far-country-lessons'),
    boonPair('open-road-fellowship', 'first-light-arrows'),
    boonPair('elder-of-the-roads', 'the-road-provides'),
    boonPair('wayfarer-patient-roads', 'wayfarer-strong-shots'),
    boonPair('wayfarer-quiet-paths', 'wayfarer-sure-strides'),
    boonPair('wayfarer-far-lanes', 'wayfarer-calm-steps'),
    boonPair('wayfarer-generous-crossings', 'wayfarer-bright-hands'),
    boonPair('wayfarer-steady-bridges', 'wayfarer-warm-shoulders'),
    boonPair('wayfarer-long-milestones', 'wayfarer-true-eyes'),
    boonPair('wayfarer-kind-borders', 'wayfarer-stout-lanterns'),
    boonPair('wayfarer-faithful-horizons', 'wayfarer-gentle-marks'),
    boonPair('wayfarer-patient-fordings', 'wayfarer-strong-hedges'),
    boonPair('wayfarer-quiet-highways', 'wayfarer-sure-trails'),
    boonPair('wayfarer-quiet-roads', 'wayfarer-sure-shots'),
    boonPair('wayfarer-far-paths', 'wayfarer-calm-strides'),
    boonPair('wayfarer-generous-lanes', 'wayfarer-bright-steps'),
    boonPair('wayfarer-steady-crossings', 'wayfarer-warm-hands'),
    boonPair('wayfarer-long-bridges', 'wayfarer-true-shoulders'),
    boonPair('wayfarer-kind-milestones', 'wayfarer-stout-eyes'),
    boonPair('wayfarer-faithful-borders', 'wayfarer-gentle-lanterns'),
    boonPair('wayfarer-patient-horizons', 'wayfarer-strong-marks'),
    boonPair('wayfarer-quiet-fordings', 'wayfarer-sure-hedges'),
    boonPair('wayfarer-far-highways', 'wayfarer-calm-trails'),
    boonPair('wayfarer-far-roads', 'wayfarer-calm-shots'),
    boonPair('wayfarer-generous-paths', 'wayfarer-bright-strides'),
    boonPair('wayfarer-steady-lanes', 'wayfarer-warm-steps'),
    boonPair('wayfarer-long-crossings', 'wayfarer-true-hands'),
    boonPair('wayfarer-kind-bridges', 'wayfarer-stout-shoulders'),
    boonPair('wayfarer-faithful-milestones', 'wayfarer-gentle-eyes'),
    boonPair('wayfarer-patient-borders', 'wayfarer-strong-lanterns'),
    boonPair('wayfarer-quiet-horizons', 'wayfarer-sure-marks'),
    boonPair('wayfarer-far-fordings', 'wayfarer-calm-hedges'),
    boonPair('wayfarer-generous-highways', 'wayfarer-bright-trails'),
    boonPair('wayfarer-generous-roads', 'wayfarer-bright-shots'),
    boonPair('wayfarer-steady-paths', 'wayfarer-warm-strides'),
    boonPair('wayfarer-long-lanes', 'wayfarer-true-steps'),
    boonPair('wayfarer-kind-crossings', 'wayfarer-stout-hands'),
    boonPair('wayfarer-faithful-bridges', 'wayfarer-gentle-shoulders'),
    boonPair('wayfarer-patient-milestones', 'wayfarer-strong-eyes'),
    boonPair('wayfarer-quiet-borders', 'wayfarer-sure-lanterns'),
    boonPair('wayfarer-far-horizons', 'wayfarer-calm-marks'),
    boonPair('wayfarer-generous-fordings', 'wayfarer-bright-hedges'),
    boonPair('wayfarer-steady-highways', 'wayfarer-warm-trails'),
  ],
  warden: [
    boonPair('briar-swing', 'patrol-step'),
    boonPair('thornwall', 'roadwarden'),
    boonPair('the-hedge-holds', 'the-long-patrol'),
    boonPair('bramblehide', 'bane-of-wilds'),
    boonPair('rooted-patience', 'monsters-bane'),
    boonPair('wrath-of-thorns', 'roads-end'),
    boonPair('gatekeeper', 'commons-keeper'),
    boonPair('shield-of-the-town', 'generous-guard'),
    boonPair('the-hedge-everlasting', 'elder-of-the-watch'),
    boonPair('warden-patient-hedges', 'warden-strong-paths'),
    boonPair('warden-quiet-watches', 'warden-sure-lanes'),
    boonPair('warden-deep-walls', 'warden-calm-steps'),
    boonPair('warden-generous-gates', 'warden-bright-hands'),
    boonPair('warden-steady-borders', 'warden-warm-shoulders'),
    boonPair('warden-long-stands', 'warden-true-eyes'),
    boonPair('warden-kind-guards', 'warden-stout-lanterns'),
    boonPair('warden-faithful-posts', 'warden-gentle-blows'),
    boonPair('warden-patient-lines', 'warden-strong-shields'),
    boonPair('warden-quiet-towers', 'warden-sure-roads'),
    boonPair('warden-quiet-hedges', 'warden-sure-paths'),
    boonPair('warden-deep-watches', 'warden-calm-lanes'),
    boonPair('warden-generous-walls', 'warden-bright-steps'),
    boonPair('warden-steady-gates', 'warden-warm-hands'),
    boonPair('warden-long-borders', 'warden-true-shoulders'),
    boonPair('warden-kind-stands', 'warden-stout-eyes'),
    boonPair('warden-faithful-guards', 'warden-gentle-lanterns'),
    boonPair('warden-patient-posts', 'warden-strong-blows'),
    boonPair('warden-quiet-lines', 'warden-sure-shields'),
    boonPair('warden-deep-towers', 'warden-calm-roads'),
    boonPair('warden-deep-hedges', 'warden-calm-paths'),
    boonPair('warden-generous-watches', 'warden-bright-lanes'),
    boonPair('warden-steady-walls', 'warden-warm-steps'),
    boonPair('warden-long-gates', 'warden-true-hands'),
    boonPair('warden-kind-borders', 'warden-stout-shoulders'),
    boonPair('warden-faithful-stands', 'warden-gentle-eyes'),
    boonPair('warden-patient-guards', 'warden-strong-lanterns'),
    boonPair('warden-quiet-posts', 'warden-sure-blows'),
    boonPair('warden-deep-lines', 'warden-calm-shields'),
    boonPair('warden-generous-towers', 'warden-bright-roads'),
    boonPair('warden-generous-hedges', 'warden-bright-paths'),
    boonPair('warden-steady-watches', 'warden-warm-lanes'),
    boonPair('warden-long-walls', 'warden-true-steps'),
    boonPair('warden-kind-gates', 'warden-stout-hands'),
    boonPair('warden-faithful-borders', 'warden-gentle-shoulders'),
    boonPair('warden-patient-stands', 'warden-strong-eyes'),
    boonPair('warden-quiet-guards', 'warden-sure-lanterns'),
    boonPair('warden-deep-posts', 'warden-calm-blows'),
    boonPair('warden-generous-lines', 'warden-bright-shields'),
    boonPair('warden-steady-towers', 'warden-warm-roads'),
  ],
  lorekeeper: [
    boonPair('well-remembered', 'star-sight'),
    boonPair('deep-lore', 'cache-finder'),
    boonPair('the-vale-remembers', 'reader-of-signs'),
    boonPair('generous-record', 'far-places'),
    boonPair('standing-of-the-vale', 'night-walker'),
    boonPair('keeper-of-gifts', 'the-far-road'),
    boonPair('town-chronicler', 'lantern-keeper'),
    boonPair('keeper-of-the-board', 'star-elder'),
    boonPair('the-long-memory', 'elder-of-the-record'),
    boonPair('lorekeeper-patient-records', 'lorekeeper-strong-paths'),
    boonPair('lorekeeper-quiet-pages', 'lorekeeper-sure-readings'),
    boonPair('lorekeeper-deep-names', 'lorekeeper-calm-steps'),
    boonPair('lorekeeper-generous-stories', 'lorekeeper-bright-hands'),
    boonPair('lorekeeper-steady-verses', 'lorekeeper-warm-marks'),
    boonPair('lorekeeper-long-letters', 'lorekeeper-true-eyes'),
    boonPair('lorekeeper-kind-accounts', 'lorekeeper-stout-lanterns'),
    boonPair('lorekeeper-faithful-memories', 'lorekeeper-gentle-gates'),
    boonPair('lorekeeper-patient-witnesses', 'lorekeeper-strong-signs'),
    boonPair('lorekeeper-quiet-chronicles', 'lorekeeper-sure-roads'),
    boonPair('lorekeeper-quiet-records', 'lorekeeper-sure-paths'),
    boonPair('lorekeeper-deep-pages', 'lorekeeper-calm-readings'),
    boonPair('lorekeeper-generous-names', 'lorekeeper-bright-steps'),
    boonPair('lorekeeper-steady-stories', 'lorekeeper-warm-hands'),
    boonPair('lorekeeper-long-verses', 'lorekeeper-true-marks'),
    boonPair('lorekeeper-kind-letters', 'lorekeeper-stout-eyes'),
    boonPair('lorekeeper-faithful-accounts', 'lorekeeper-gentle-lanterns'),
    boonPair('lorekeeper-patient-memories', 'lorekeeper-strong-gates'),
    boonPair('lorekeeper-quiet-witnesses', 'lorekeeper-sure-signs'),
    boonPair('lorekeeper-deep-chronicles', 'lorekeeper-calm-roads'),
    boonPair('lorekeeper-deep-records', 'lorekeeper-calm-paths'),
    boonPair('lorekeeper-generous-pages', 'lorekeeper-bright-readings'),
    boonPair('lorekeeper-steady-names', 'lorekeeper-warm-steps'),
    boonPair('lorekeeper-long-stories', 'lorekeeper-true-hands'),
    boonPair('lorekeeper-kind-verses', 'lorekeeper-stout-marks'),
    boonPair('lorekeeper-faithful-letters', 'lorekeeper-gentle-eyes'),
    boonPair('lorekeeper-patient-accounts', 'lorekeeper-strong-lanterns'),
    boonPair('lorekeeper-quiet-memories', 'lorekeeper-sure-gates'),
    boonPair('lorekeeper-deep-witnesses', 'lorekeeper-calm-signs'),
    boonPair('lorekeeper-generous-chronicles', 'lorekeeper-bright-roads'),
    boonPair('lorekeeper-generous-records', 'lorekeeper-bright-paths'),
    boonPair('lorekeeper-steady-pages', 'lorekeeper-warm-readings'),
    boonPair('lorekeeper-long-names', 'lorekeeper-true-steps'),
    boonPair('lorekeeper-kind-stories', 'lorekeeper-stout-hands'),
    boonPair('lorekeeper-faithful-verses', 'lorekeeper-gentle-marks'),
    boonPair('lorekeeper-patient-letters', 'lorekeeper-strong-eyes'),
    boonPair('lorekeeper-quiet-accounts', 'lorekeeper-sure-lanterns'),
    boonPair('lorekeeper-deep-memories', 'lorekeeper-calm-gates'),
    boonPair('lorekeeper-generous-witnesses', 'lorekeeper-bright-signs'),
    boonPair('lorekeeper-steady-chronicles', 'lorekeeper-warm-roads'),
  ],
  gardener: [
    boonPair('orchard-hand', 'green-fingers'),
    boonPair('keeper-of-trees', 'bumper-harvest'),
    boonPair('the-orchard-provides', 'the-wild-garden'),
    boonPair('acorn-luck', 'seed-sense'),
    boonPair('patient-hands', 'kind-water'),
    boonPair('old-oak-friend', 'sowers-blessing'),
    boonPair('commons-gardener', 'deep-roots'),
    boonPair('orchard-elder', 'the-generous-bed'),
    boonPair('keeper-of-the-green', 'the-tending-hand'),
    boonPair('gardener-patient-rows', 'gardener-strong-paths'),
    boonPair('gardener-quiet-beds', 'gardener-sure-lanes'),
    boonPair('gardener-deep-orchards', 'gardener-calm-steps'),
    boonPair('gardener-generous-gardens', 'gardener-bright-hands'),
    boonPair('gardener-steady-furrows', 'gardener-warm-shoulders'),
    boonPair('gardener-long-seeds', 'gardener-true-eyes'),
    boonPair('gardener-kind-branches', 'gardener-stout-lanterns'),
    boonPair('gardener-faithful-waters', 'gardener-gentle-gates'),
    boonPair('gardener-patient-borders', 'gardener-strong-hedges'),
    boonPair('gardener-quiet-seasons', 'gardener-sure-roads'),
    boonPair('gardener-quiet-rows', 'gardener-sure-paths'),
    boonPair('gardener-deep-beds', 'gardener-calm-lanes'),
    boonPair('gardener-generous-orchards', 'gardener-bright-steps'),
    boonPair('gardener-steady-gardens', 'gardener-warm-hands'),
    boonPair('gardener-long-furrows', 'gardener-true-shoulders'),
    boonPair('gardener-kind-seeds', 'gardener-stout-eyes'),
    boonPair('gardener-faithful-branches', 'gardener-gentle-lanterns'),
    boonPair('gardener-patient-waters', 'gardener-strong-gates'),
    boonPair('gardener-quiet-borders', 'gardener-sure-hedges'),
    boonPair('gardener-deep-seasons', 'gardener-calm-roads'),
    boonPair('gardener-deep-rows', 'gardener-calm-paths'),
    boonPair('gardener-generous-beds', 'gardener-bright-lanes'),
    boonPair('gardener-steady-orchards', 'gardener-warm-steps'),
    boonPair('gardener-long-gardens', 'gardener-true-hands'),
    boonPair('gardener-kind-furrows', 'gardener-stout-shoulders'),
    boonPair('gardener-faithful-seeds', 'gardener-gentle-eyes'),
    boonPair('gardener-patient-branches', 'gardener-strong-lanterns'),
    boonPair('gardener-quiet-waters', 'gardener-sure-gates'),
    boonPair('gardener-deep-borders', 'gardener-calm-hedges'),
    boonPair('gardener-generous-seasons', 'gardener-bright-roads'),
    boonPair('gardener-generous-rows', 'gardener-bright-paths'),
    boonPair('gardener-steady-beds', 'gardener-warm-lanes'),
    boonPair('gardener-long-orchards', 'gardener-true-steps'),
    boonPair('gardener-kind-gardens', 'gardener-stout-hands'),
    boonPair('gardener-faithful-furrows', 'gardener-gentle-shoulders'),
    boonPair('gardener-patient-seeds', 'gardener-strong-eyes'),
    boonPair('gardener-quiet-branches', 'gardener-sure-lanterns'),
    boonPair('gardener-deep-waters', 'gardener-calm-gates'),
    boonPair('gardener-generous-borders', 'gardener-bright-hedges'),
    boonPair('gardener-steady-seasons', 'gardener-warm-roads'),
  ],
};
// What monsters carry, now that gear is a thing (Phase C drop table):
// gear chances are per-def [defId, probability]; arrows are a range.
const DROP_TABLE = [
  { gear: [['woodmans-hatchet', 0.16], ['vale-longknife', 0.08], ['coppice-bill', 0.12], ['reaping-sickle', 0.06]], arrows: [0.30, 1, 2] },  // goblin
  { gear: [['wolfhide-mantle', 0.12], ['barrow-dagger', 0.05]], arrows: [0.35, 1, 2] },      // great wolf — the hide off its back, its first gear
  { gear: [['thornwood-staff', 0.05], ['rowan-wand', 0.05], ['thornweave-shawl', 0.06]], arrows: [] }, // forest spider
  { gear: [['bright-sword', 0.25], ['ring-mail', 0.20], ['star-forged-blade', 0.18], ['ironwood-plate', 0.15], ['blackwood-maul', 0.12], ['hollow-greatbow', 0.10]], arrows: [0.5, 2, 3] }, // cave troll
];
const ALPHA_DROPS = [
  { gear: [['bright-sword', 0.6], ['vale-longknife', 0.4], ['the-iron-pot', 0.10], ['oathkeeper', 0.08], ['foresters-axe', 0.35], ['militia-spear', 0.30]], arrows: [1, 2, 4] },
  { gear: [['ring-mail', 0.5], ['short-bow', 0.4], ['farshot', 0.10], ['the-weathercloak', 0.10], ['fen-bow', 0.35], ['wolfhide-mantle', 0.30]], arrows: [1, 3, 5] },
  { gear: [['thornwood-staff', 0.6], ['lorekeepers-robe', 0.4], ['starwood-staff', 0.12], ['chroniclers-robe', 0.10], ['pilgrims-staff', 0.35], ['pilgrims-weave', 0.30]], arrows: [] },
  { gear: [['star-forged-blade', 0.5], ['star-silver-mail', 0.35], ['wardens-broadsword', 0.3], ['oathworn-mail', 0.12], ['hearthkeepers-apron', 0.10], ['the-iron-pot', 0.06], ['oathkeeper', 0.06], ['farshot', 0.06], ['starwood-staff', 0.06], ['executioners-axe', 0.30], ['starfall-spear', 0.25], ['barrow-kings-mail', 0.20], ['road-brigandine', 0.30]], arrows: [1, 2, 4] },
];
const CACHE_GEAR = ['vale-longknife', 'short-bow', 'padded-gambeson', 'lorekeepers-robe', 'ring-mail', 'shepherds-crook', 'foresters-axe', 'boiled-leather', 'pilgrims-staff', 'fen-bow', 'quilted-coat', 'herdsman-sling'];
const CACHE_RANGED = CACHE_GEAR.filter((id) => WEAPON_BY_ID[id] && WEAPON_BY_ID[id].ranged);
const PROJ_SPEED = 15; // tiles per second, an arrow's honest flight
// kind index is the wire order: 0 goblin, 1 great wolf, 2 forest spider, 3 cave troll
// spd is tiles per second (actors now glide on float positions).
// Open-country counts (item 38, Daniel, Jan 1, 2027): the doubling
// quadrupled the land and the counts never moved, so the density a
// walker FEELS fell to a quarter in the open country. These restore
// the old per-mile density, and a touch more — his verdict outranks
// the earlier 'snitch'. The cave troll stays at 2: its bodies are
// the nook's keepers, placed by hand, and scarce by design.
const MONSTER_KINDS = [
  { name: 'goblin',        hp: 20,  atk: 4,  def: 0, xp: 5,   spd: 3.2, aggro: 4, drop: 0.30, maxTier: 2, respawnMs: 90_000,  count: 76, seedDrop: 0.35, seedType: 'garden' },
  { name: 'great wolf',    hp: 16,  atk: 6,  def: 0, xp: 6,   spd: 4.6, aggro: 5, drop: 0.30, maxTier: 2, respawnMs: 120_000, count: 46, seedDrop: 0.30, seedType: 'sapling' },
  { name: 'forest spider', hp: 26,  atk: 7,  def: 1, xp: 8,   spd: 3.2, aggro: 4, drop: 0.38, maxTier: 3, respawnMs: 120_000, count: 42, seedDrop: 0.40, seedType: 'flowers' },
  { name: 'cave troll',    hp: 130, atk: 14, def: 3, xp: 25,  spd: 2.5, aggro: 6, drop: 1.0,  maxTier: 3, respawnMs: 180_000, count: 2,  seedDrop: 1.0,  seedType: null },
];
const PLANT_TYPES = ['sapling', 'garden', 'flowers'];
// Forage — everything plantable in the Vale is found, never given.
// Berry bushes bear BERRIES (Daniel, Jan 1, 2027: a bush gives fruit,
// not "garden seeds" — the fruit is eaten for health or planted, for
// a berry carries its seeds), wildflower patches hold flower seeds,
// and the great oaks drop the acorns that grow into saplings. Garden
// seeds — which plant the same berry row a berry does — are goblin
// loot. A gathered source rests (regrows) on a wall-clock timer
// before it can be gathered again.
const FORAGE = {
  // Item 66 (Daniel, Jan 1, 2027): every gather verb names its
  // scope on its face — the ONE source you stand at, never all.
  berries: { tile: 'b', range: 1.9,  regrowMs: 12 * 60_000, label: 'berry bush',       verb: 'Gather berries — this bush' },
  flowers: { tile: 'w', range: 1.35, regrowMs: 8 * 60_000, label: 'wildflower patch', verb: 'Gather flower seeds — this patch' },
  sapling: { tile: 'O', range: 1.9,  regrowMs: 10 * 60_000, label: 'great oak',        verb: 'Gather fallen acorns — this oak' },
  arrow:   { tile: 'y', range: 1.9,  regrowMs: 6 * 60_000, label: 'coppice',          verb: 'Cut arrow shafts — this coppice' },
};
const FORAGE_TYPES = ['berries', 'flowers', 'sapling', 'arrow']; // wire order in the fg feed
const SEED_NOUN = { sapling: ['acorn', 'acorns'], garden: ['garden seed', 'garden seeds'], flowers: ['flower seed', 'flower seeds'], berries: ['basket of berries', 'baskets of berries'], arrow: ['arrow', 'arrows'] };
const SEED_NEED = { sapling: 'an acorn', garden: 'a garden seed', flowers: 'a flower seed', berries: 'a berry' };
const SEED_WHERE = {
  sapling: 'Oaks drop them — look for fallen acorns beneath the great oaks.',
  garden: 'Goblins carry them, now and then. A berry plants the same row, and bushes bear those.',
  flowers: 'Wildflower patches in the meadows hold them.',
  berries: 'The berry bushes in the wilds bear them — and your own rows yield them.',
  arrow: 'Cut straight shafts at a coppice in the wilds — or find them on goblins and wolves.',
};
const PLANT_LABEL = { sapling: 'a sapling', garden: 'a blueberry bush', flowers: 'flowers', berries: 'a blueberry bush' };
// What a planting is CALLED when the game speaks of it (item 27,
// Daniel, Jan 1, 2027: "it doesn't say what each plant is" — a
// 'garden' planting is a berry row, and now says so).
const PLANT_NAME = { sapling: 'sapling', garden: 'blueberry bush', flowers: 'flowers' };
// What each plantable good GROWS: a berry plants a berry row, for a
// berry carries its seeds (item 31). Keys are pouch goods; values
// are planting types.
const PLANT_FROM = { sapling: 'sapling', garden: 'garden', flowers: 'flowers', berries: 'garden' };

// Item 48 (Daniel, Jan 1, 2027): varieties and terroir. A variety
// is a name + a palette + a shape family, crossed parametrically
// — a flat bench of silhouettes wearing cultivar names and color
// combinations, so the art burden stays flat while the variety
// runs into the hundreds (60 berry sorts, 60 oaks, 72 flowers).
// The berry bench is blueberries, properly (Daniel's rider):
// real northern highbush names, a half-high or two, and a wild
// lowbush for the open country. No town grows them all: each
// town's soil — and each stretch of open country — carries its
// own subset (the terroir), dealt by a steady hash, and the only
// road to a sort your land lacks is a gift from someone who
// lives where it ripens (stage B). A planting's variety is dealt
// once, at planting, from its ground's subset, and kept.
const VARIETY = {
  garden: {
    names: ['Duke', 'Bluecrop', 'Patriot', 'Jersey', 'Elliott', 'Chandler', 'Reka', 'Northland', 'Northblue', 'Chippewa', 'Polaris', 'Wild Lowbush'],
    pals: 5, suffix: ' blueberries',
  },
  sapling: {
    names: ['White Oak', 'Burr Oak', 'Red Oak', 'Scarlet Oak', 'Swamp White Oak', 'Pin Oak', 'Chestnut Oak', 'Shingle Oak', 'Willow Oak', 'Laurel Oak'],
    pals: 6, suffix: '',
  },
  flowers: {
    names: ['Purple Coneflower', 'Black-Eyed Susan', 'Wild Lupine', 'New England Aster', 'Goldenrod', 'Blazing Star', 'Milkweed', 'Wild Poppy', 'Bee Balm', 'Columbine', 'Coreopsis', 'Prairie Phlox'],
    pals: 6, suffix: '',
  },
};
const varietyCount = (kind) => VARIETY[kind].names.length * VARIETY[kind].pals;
const varietyNameIdx = (kind, v) => Math.floor(v / VARIETY[kind].pals);
const varietyPalIdx = (kind, v) => v % VARIETY[kind].pals;
const varietyDisplay = (kind, v) => (v == null || v < 0 || !VARIETY[kind])
  ? null
  : VARIETY[kind].names[varietyNameIdx(kind, v)] + VARIETY[kind].suffix;
// A steady little hash — the terroir must deal the same subsets
// on every boot, with no stored table to keep.
const vHash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
// The terroir: a region keeps a variety if the hash says so
// (~58% of each kind's sorts), with two standing rules — the
// Wild Lowbush grows only in open country, never in a town's
// soil, and a town's garden bench always holds at least the
// honest staple sorts (the first three names of each kind).
function varietyInTerroir(kind, v, region) {
  const def = VARIETY[kind];
  const nameIdx = varietyNameIdx(kind, v);
  if (kind === 'garden' && nameIdx === def.names.length - 1) return region === 'open';
  if (region !== 'open' && nameIdx < 3) return true;
  return vHash(kind + ':' + v + ':' + region) % 100 < 58;
}
function pickVariety(kind, region, seed) {
  const all = [];
  for (let v = 0; v < varietyCount(kind); v++) if (varietyInTerroir(kind, v, region)) all.push(v);
  const pool = all.length ? all : Array.from({ length: varietyCount(kind) }, (_, v) => v);
  return pool[vHash(kind + ':' + region + ':' + seed) % pool.length];
}
const plantingDisplay = (pl) => (pl.golden ? 'Golden Oak' : varietyDisplay(pl.type, pl.variety) || PLANT_NAME[pl.type] || pl.type);

// Item 48, stage B: cuttings — a named sort that travels. A
// grown planting's final harvest leaves one cutting of its own
// variety; a cutting rides the pouch as its own stack
// ('cut:garden:17'), flows through the community chest like any
// plant goods (GEAR law untouched — exclusives only, as ever),
// and plants as its sort wherever it lands. Nothing ex nihilo:
// cuttings are born only at a harvest, or received as a gift.
const CUT_RE = /^cut:(sapling|garden|flowers):(\d+)$/;
const parseCut = (item) => {
  const m = CUT_RE.exec(item || '');
  if (!m) return null;
  const v = Number(m[2]);
  if (!VARIETY[m[1]] || v < 0 || v >= varietyCount(m[1])) return null;
  return { kind: m[1], v };
};
const cutItem = (kind, v) => `cut:${kind}:${v}`;
const cutName = (kind, v) => `${varietyDisplay(kind, v)} cutting`;
const cutNameOf = (item) => { const c = parseCut(item); return c ? cutName(c.kind, c.v) : item; };
// (The old HARVEST table — flat golden acorns and standing for
// uprooting a plant — was removed with the final harvest
// itself, item 71, Jan 1, 2027. Gathering now pays the yield
// table, the same one the season's tick uses.)
// Item 53 (Daniel, Jan 1, 2027): a garden's measure is its
// squares — PLOT_W x PLOT_H of them, twenty, all visible in the
// garden sheet. The old cap of twelve said "full" while eight
// empty squares stared at the player; full now means full of
// living plantings he can count with his own eyes.
const MAX_PLANTS_PER_PLOT = 20;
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
// hollow's treasure nook opens only while two distinct heroes stand on
// both stones at once. The gate counts heroes — passkeys — not the
// hands behind them; the copy says heroes, never "two humans."
const STONES = [{ x: 50, y: 11 }, { x: 50, y: 17 }];
const GATE_TILE = { x: 53, y: 14 };
const NOOK = { x0: 54, y0: 9, x1: 61, y1: 19 };

// The ladder (lengthened Dec 31, 2026, at Daniel's word; raised
// to fifty Jan 1, 2027, item 61, also at his word): a boon choice
// waiting at every rung past the first. The first nine rungs keep
// the Dec 31 prices exactly — 40, 110, 200, 310, 440, 590, 760,
// 950, 1160; 4,560 standing to level 10 — and from level 10 the
// road lengthens gently: each rung costs 4% more than the one
// before (1400 at 10, ~2,072 at 20, ~3,068 at 30, ~4,543 at 40,
// ~6,466 at 49), about 137,588 standing in all. The top is a
// long-horizon crown reached by varied living over months, not
// a treadmill: at Daniel's own pace (~200 standing a day of real
// play) it stands a year or two out, and no single repeated act
// buys it faster than living widely does. At the top the ladder
// ENDS: a hero there is an elder, and what they earn beyond it
// becomes overflow for the Tending — the Tending opens at 50
// now, as the law "overflow at the top" requires. A stored hero
// keeps their level and their progress toward the next rung
// exactly; the curve only re-prices the road ahead.
// The body's growth tapers with the years (also item 61, so a
// high hero is richer in the Vale's ways without making the
// Darkness trivial): health +6 a level through 10, then +2;
// attack +2 a level through 10, then +1 every other level.
const MAX_LEVEL = 50;
function xpNeed(level) {
  if (level < 10) return 40 + (level - 1) * 60 + (level - 1) * (level - 1) * 10;
  return Math.round(1400 * Math.pow(1.04, level - 10));
}
function maxHp(p) {
  const l = p.level - 1;
  return CLASSES[p.cls].hp + Math.min(l, 9) * 6 + Math.max(0, l - 9) * 2;
}
// What the equipped things truly contribute in THIS hero's hands:
// the heft law, applied to weapon damage and armor protection alike.
const effWeaponDmg = (p) => (p.wDef ? Math.round(p.wDef.dmg * heftFraction(p.wDef, p.cls)) : 0);
const effArmorDef = (p) => (p.aDef ? Math.round(p.aDef.def * heftFraction(p.aDef, p.cls)) : 0);
function effAtk(p) {
  const l = p.level - 1;
  return CLASSES[p.cls].atk + Math.min(l, 9) * 2 + Math.floor(Math.max(0, l - 9) / 2) + effWeaponDmg(p);
}
function effDef(p) { return CLASSES[p.cls].def + effArmorDef(p) + (p.fx ? (p.fx.ward || 0) : 0); }
// A hero's boons, summed into one effect sheet. The machinery is one;
// only the names and the law differ by class.
function fxOf(p) {
  const fx = {};
  for (const id of p.boons || []) {
    const b = BOON_BY_ID[id];
    if (!b) continue;
    for (const [k, v] of Object.entries(b.fx)) fx[k] = (fx[k] || 0) + v;
  }
  return fx;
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
//   'y' coppice (forage: arrow shafts) — solid, cut from beside it
const FLOOR = new Set(['.', 'd', 'f', 'h', '=', 'S', 'p', 'w']);

// The founding Vale's fixed features, snapshotted at module load —
// before any founding can move the live markers (VILLAGE, STONES,
// GATE_TILE, NOOK, PLOT_ANCHORS) to the rebuilt world's ground.
// generateTerrain below is the OLD Vale exactly as it was, forever:
// it reads only this snapshot, so it stays true no matter what
// world the server has since founded.
const LEGACY_FEATURES = {
  village: { ...VILLAGE },
  stones: STONES.map((s) => ({ ...s })),
  gate: { ...GATE_TILE },
  nook: { ...NOOK },
  plots: PLOT_ANCHORS.map(([x, y]) => [x, y]),
};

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
  for (const s of LEGACY_FEATURES.stones) set(s.x, s.y, 'S');
  // The treasure nook: walled with hills, one gated gap on its west side.
  for (let y = 8; y <= 20; y++) set(53, y, 'T');
  set(LEGACY_FEATURES.gate.x, LEGACY_FEATURES.gate.y, 'G');
  for (let x = 54; x <= 62; x++) { set(x, 8, 'H'); set(x, 20, 'H'); }
  for (let y = 8; y <= 20; y++) set(62, y, 'H');
  for (let y = LEGACY_FEATURES.nook.y0; y <= LEGACY_FEATURES.nook.y1; y++)
    for (let x = LEGACY_FEATURES.nook.x0; x <= LEGACY_FEATURES.nook.x1; x++) set(x, y, 'h');
  set(LEGACY_FEATURES.gate.x, LEGACY_FEATURES.gate.y, 'G');
  // Homesteads ring the village: tilled plots over ordinary ground.
  for (const [ax, ay] of LEGACY_FEATURES.plots) {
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
    const inPlot = (x, y) => LEGACY_FEATURES.plots.some(([ax, ay]) => x >= ax && x < ax + PLOT_W && y >= ay && y < ay + PLOT_H);
    const chebV = (x, y) => Math.max(Math.abs(x - LEGACY_FEATURES.village.x), Math.abs(y - LEGACY_FEATURES.village.y));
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
    scatter(14, 'y', (x, y) => open(x, y) && chebV(x, y) >= 6); // coppices: young stands, cut for arrow shafts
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
// The growing world — towns beyond the Vale
// ---------------------------------------------------------------------------
// When every plot in every town is claimed and a newcomer arrives, a
// new town is generated eastward: the Vale's grammar (green, board,
// chest, a ring of 24 plots, burrows, an orchard corner) with a
// character of its own, joined to its nearest neighbor by a road.
// Names are Daniel's, drawn in order, never reused. Everything
// generated is persisted and permanent — see TOWNS-DESIGN.md.
//
// THE REBUILD (Dec 31, 2026): the canvas shrank from 46×52 to 34×38,
// so a town reads as a place, not a sprawl — green, chest and board
// at the heart, the 24 plots ringed close, burrows beside their
// plots, the orchard in its corner. The Vale itself was regenerated
// on the new pattern (generateValeWorld below): condensed town, its
// own belt (62 since the doubling), four zones re-seeded in its Marches, notables and
// the fellowship hollow in its Commons. Heroes carried over whole;
// the old country's shape did not.
const TOWN_W = 34;
const TOWN_H = 38;
const TOWN_GAP = 24; // tiles of wilds between one town's edge and the next (the old measure; regions now read town records)
// The Levitical measure (Daniel, Dec 31, 2026): every town founded
// from now on stands in a prescribed country of its own — a wildland
// belt of 44 tiles on every side of its canvas, allotted at founding
// and permanent, the way the pastureland was measured out around the
// Levitical cities. The belt sorts itself into three bands by
// distance from the canvas: the Commons (the first ~15 tiles —
// forage, notables, wild-planting country, no lairs), the Wilds
// (the next ~15 — wandering monsters, rarer forage, caches), and the
// Marches (the outer ~14 — the town's zones and their alphas).
// Territories meet belt-to-belt, so every tile of the world belongs
// to some town's country. Since the rebuild, the Vale is measured
// like every other town: the founding country takes the same belt.
const BELT = 62;
const TERR_W = TOWN_W + 2 * BELT; // 158
const TERR_H = TOWN_H + 2 * BELT; // 162
const COMMONS_D = 21; // band distance ≤ 21 from the canvas: the Commons
const WILDS_D = 42;   // ≤ 42: the Wilds; beyond: the Marches
// The belt was 44 until the doubling (item 10, Dec 31, 2026):
// Daniel asked for twice the country around the town, and 62 is
// the belt whose ring holds it (the territory's area grows from
// 122x126 to 158x162 — the land around the canvas itself just
// about doubles). The bands keep their old proportions of the
// belt (15/30 of 44 -> 21/42 of 62), so the Commons stay the
// near country and the Marches the far, in the same spirit.
// Wild planting (the garden round): a hero's lamps in the wild
// country. The cap grows with level — trust earned by living here —
// and never past the ceiling, so the wilds stay wild.
const WILD_CAP_BASE = 6;
const WILD_CAP_PER_LEVEL = 3;
const WILD_CAP_MAX = 24;
const wildCapFor = (level) => Math.min(WILD_CAP_MAX, WILD_CAP_BASE + WILD_CAP_PER_LEVEL * (Math.max(1, level) - 1));
const WILD_SPACING = 2; // a wild planting stands at least this far (Chebyshev) from any other
const PLANT_LIGHT_R = 3; // the pool of light a tended wild planting holds
const TOWN_NAMES = [
  "Miller's Hollow", 'Brambleford', 'Eastmere', 'Thistledown', 'Alderwick',
  'Willowmere', 'Barrowfield', 'Copse End', 'Fenwick Hollow', "Rook's Perch",
];
const TOWN_CHARACTERS = ['river', 'hill', 'forest', 'lake'];
const NOTABLE_DEFS = [
  { kind: 'tower', name: "Widow's Tower", plaque: 'From this height, every roof in the valley looks small and dear.' },
  { kind: 'ruin', name: 'The Broken Stair', plaque: 'It climbed to a door that is no longer there.' },
  { kind: 'chapel', name: 'The Sunken Chapel', plaque: 'The roof is gone. The quiet stayed.' },
  { kind: 'quarry', name: 'The Old Quarry', plaque: 'Stone was taken here for walls that still stand in the towns.' },
  { kind: 'tower', name: 'Rook Tower', plaque: 'The rooks nest here still, and keep their own counsel.' },
  { kind: 'watch', name: 'The Fallen Watch', plaque: 'Someone once kept watch from here, so others could sleep.' },
];
const CHEST_STANDING_PER = 2;  // standing per item given to a chest…
const CHEST_STANDING_CAP = 10; // …capped per day, so giving is never farmed

// ---------------------------------------------------------------------------
// Wilderness zones (Phase C): the wilds are named country. Each zone
// has its own spawn table, one lair, and one alpha — a bigger, named
// monster that holds the lair and returns only slowly. Zones press on
// the roads but never camp them: nothing hostile spawns on a road.
// ---------------------------------------------------------------------------
const ALPHA_RESPAWN_MS = 10 * 60_000;
const VALE_ZONES = [
  { name: 'Goblin Warrens', x0: 33, y0: 2, x1: 48, y1: 12, spawns: { 0: 17 }, lair: { x: 44, y: 5 }, alphaKind: 0, alphaName: 'Old Grubjaw' },
  { name: 'Wolfwood', x0: 2, y0: 42, x1: 13, y1: 61, spawns: { 1: 13 }, lair: { x: 6, y: 52 }, alphaKind: 1, alphaName: 'Greyfang' },
  { name: 'Hollow Webs', x0: 14, y0: 42, x1: 24, y1: 61, spawns: { 2: 15 }, lair: { x: 19, y: 55 }, alphaKind: 2, alphaName: 'The Widow of the Webs' },
  { name: "The Troll's Hill", x0: 47, y0: 7, x1: 62, y1: 21, spawns: { 0: 9 }, lair: { x: 57, y: 14 }, alphaKind: 3, alphaName: 'Boulderback' },
];
const TOWN_ZONE_TEMPLATES = [
  { name: 'The Howling Pines', spawns: { 1: 10, 2: 8 }, alphaKind: 1, alphaName: 'The White Wolf' },
  { name: 'Bramble Deep', spawns: { 0: 15, 2: 7 }, alphaKind: 0, alphaName: 'King Bramble' },
  { name: 'The Sunken Fen', spawns: { 2: 13, 0: 7 }, alphaKind: 2, alphaName: 'The Fen Widow' },
  { name: 'Crowhaunt Wood', spawns: { 1: 8, 0: 10 }, alphaKind: 1, alphaName: 'Old Crowhaunt' },
  { name: 'The Ashen Hollow', spawns: { 0: 13, 2: 8 }, alphaKind: 0, alphaName: 'Mother Ash' },
  { name: 'Thornbrake', spawns: { 0: 10, 1: 8 }, alphaKind: 1, alphaName: 'Thornback' },
];

// One town's canvas, in local tiles. The Vale's grammar at a slightly
// smaller footprint: a green at the heart, a main street through it, a
// lane crossing, the board post and the chest on the green, burrows
// nearby, an orchard in one corner, and 24 plots ringed around — while
// the rolled character (a river through the east, a lake in the
// north-east, a hill in the north-west, deep woods in the south-west)
// claims a zone of its own. Mirrored by coin-flip for variety.
function generateTownCanvas(rng, character) {
  const W = TOWN_W, H = TOWN_H;
  const g = [];
  for (let y = 0; y < H; y++) g.push(new Array(W).fill('.'));
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) g[y][x] = c; };
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 'H' : g[y][x]);
  const cx = 17, cy = 19;
  const streetY = cy, laneX = cx;
  const zones = {
    NW: { x0: 2, y0: 2, x1: 13, y1: 13 },
    NE: { x0: 21, y0: 2, x1: 32, y1: 13 },
    SW: { x0: 2, y0: 24, x1: 13, y1: 35 },
    SE: { x0: 21, y0: 24, x1: 32, y1: 35 },
  };
  const featureZone = { river: 'NE', lake: 'NE', hill: 'NW', forest: 'SW' }[character] || 'NE';
  if (character === 'river') {
    for (let y = 2; y <= H - 3; y++) { set(26, y, '~'); set(27, y, '~'); }
  } else if (character === 'lake') {
    const z = zones.NE;
    for (let y = z.y0; y <= z.y1; y++) for (let x = z.x0; x <= z.x1; x++) {
      const d = ((x - 24) / 5.5) ** 2 + ((y - 8) / 3.4) ** 2;
      if (d < 1 && rng() > 0.12) set(x, y, '~');
    }
  } else if (character === 'hill') {
    const z = zones.NW;
    for (let y = z.y0; y <= z.y1; y++) for (let x = z.x0; x <= z.x1; x++) {
      const d = Math.hypot(x - 8, y - 8);
      if (d < 3.6) set(x, y, 'H'); else if (d < 5.6) set(x, y, rng() < 0.55 ? 'h' : 'H');
    }
    for (let n = 0; n < 5; n++) set(z.x0 + Math.floor(rng() * 12), z.y0 + Math.floor(rng() * 12), 'r');
  } else if (character === 'forest') {
    const z = zones.SW;
    for (let y = z.y0; y <= z.y1; y++) for (let x = z.x0; x <= z.x1; x++) { set(x, y, 'f'); if (rng() < 0.55) set(x, y, 'T'); }
  }
  // Streets: the main street through the green's row, a lane crossing
  // it — bridges where they meet water, as in the Vale.
  for (let x = 0; x < W; x++) set(x, streetY, at(x, streetY) === '~' ? '=' : 'd');
  for (let y = 2; y <= H - 3; y++) set(laneX, y, at(laneX, y) === '~' ? '=' : 'd');
  // The green itself, kept clear.
  for (let y = cy - 3; y <= cy + 3; y++) for (let x = cx - 3; x <= cx + 3; x++) {
    if (['T', 'o', 'f', 'H', 'h', '~'].includes(at(x, y))) set(x, y, '.');
  }
  let board = { x: cx + 2, y: cy - 3 };
  let chest = { x: cx - 2, y: cy - 2 };
  let green = { x: cx, y: cy };
  set(board.x, board.y, 'P');
  // The ring of homesteads: candidate anchors on rectangular rings
  // around the green, kept where the ground can be tilled and the
  // green left in peace — shuffled, so every town's ring differs.
  // The condensed canvas is tight country for 24 plots: the rings
  // keep a path's width between gardens, and if the ground still
  // runs short, a last scan lets the final gardens stand
  // shoulder-to-shoulder rather than leave a hero unhomed.
  const plots = [];
  const plotFree = (ax, ay, gap = 1) => {
    if (ax < 1 || ay < 1 || ax + PLOT_W > W - 1 || ay + PLOT_H > H - 1) return false;
    for (let y = ay; y < ay + PLOT_H; y++) for (let x = ax; x < ax + PLOT_W; x++) {
      if (!['.', 'd', 'f', 'T', 'H', 'h'].includes(at(x, y))) return false;
    }
    if (ax < cx + 4 && ax + PLOT_W > cx - 4 && ay < cy + 4 && ay + PLOT_H > cy - 4) return false;
    for (const q of plots) {
      if (ax < q.x + PLOT_W + gap && ax + PLOT_W + gap > q.x && ay < q.y + PLOT_H + gap && ay + PLOT_H + gap > q.y) return false;
    }
    return true;
  };
  const shuffled = (list) => {
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
    return list;
  };
  const tryRing = (hx, hy) => {
    const cands = [];
    for (let x = cx - hx; x <= cx + hx - PLOT_W; x += 3) { cands.push([x, cy - hy]); cands.push([x, cy + hy - PLOT_H]); }
    for (let y = cy - hy + 3; y <= cy + hy - PLOT_H - 2; y += 3) { cands.push([cx - hx, y]); cands.push([cx + hx - PLOT_W, y]); }
    for (const [ax, ay] of shuffled(cands)) { if (plots.length >= 24) break; if (plotFree(ax, ay)) plots.push({ x: ax, y: ay }); }
  };
  tryRing(13, 14);
  if (plots.length < 24) tryRing(11, 12);
  if (plots.length < 24) tryRing(15, 16);
  if (plots.length < 24) {
    const all = [];
    for (let y = 1; y <= H - PLOT_H - 1; y++) for (let x = 1; x <= W - PLOT_W - 1; x++) all.push([x, y]);
    for (const [ax, ay] of shuffled(all)) { if (plots.length >= 24) break; if (plotFree(ax, ay)) plots.push({ x: ax, y: ay }); }
    if (plots.length < 24) {
      // The last resort packs tight and in order — row by row, no
      // shuffle — so a stubborn character (a wide lake, a long
      // river) cannot leave a hero unhomed for want of tidiness.
      for (const [ax, ay] of all) { if (plots.length >= 24) break; if (plotFree(ax, ay, 0)) plots.push({ x: ax, y: ay }); }
    }
  }
  for (const pl of plots) {
    for (let y = pl.y; y < pl.y + PLOT_H; y++) for (let x = pl.x; x < pl.x + PLOT_W; x++) set(x, y, 'p');
  }
  // The orchard takes a corner the character did not claim — after
  // the plots are rung, so its trees fill the corner ground the
  // ring left free rather than sterilizing it beforehand.
  const oz = zones[['SE', 'SW', 'NE', 'NW'].find((z) => z !== featureZone)];
  for (let x = oz.x0 + 2; x <= oz.x1 - 2; x += 2) for (let y = oz.y0 + 2; y <= oz.y1 - 2; y += 2) {
    if (at(x, y) === '.' || at(x, y) === 'f') set(x, y, 'o');
  }
  // Round-door burrow homes stand beside their plots now (the
  // rebuild's condensed grammar): the first plots in the ring each
  // get a burrow at a corner where plain ground allows; if the ring
  // leaves too few corners free, the rest stand near the green, as
  // burrows always did.
  {
    let burrows = 0;
    const beside = (pl) => [
      [pl.x - 1, pl.y - 1], [pl.x + PLOT_W, pl.y - 1], [pl.x - 1, pl.y + PLOT_H], [pl.x + PLOT_W, pl.y + PLOT_H],
      [pl.x + 2, pl.y - 1], [pl.x - 1, pl.y + 1], [pl.x + PLOT_W, pl.y + 1], [pl.x + 2, pl.y + PLOT_H],
    ];
    for (const pl of plots) {
      if (burrows >= 5) break;
      for (const [bx, by] of beside(pl)) {
        if (bx >= 1 && by >= 1 && bx < W - 1 && by < H - 1 && at(bx, by) === '.') { set(bx, by, 'B'); burrows++; break; }
      }
    }
    if (burrows < 3) {
      for (const [bx, by] of [[cx - 6, cy - 4], [cx + 4, cy - 5], [cx - 5, cy + 3], [cx + 5, cy + 4], [cx - 1, cy - 6]]) {
        if (burrows >= 5) break;
        if (at(bx, by) === '.') { set(bx, by, 'B'); burrows++; }
      }
    }
  }
  // Dressing and forage, in the Vale's proportions: a fuller ground,
  // berry bushes and wildflowers in the near wilds, great oaks chosen
  // from the town's own trees.
  const chebC = (x, y) => Math.max(Math.abs(x - cx), Math.abs(y - cy));
  const openGround = (x, y) => at(x, y) === '.' && chebC(x, y) > 4;
  const scatter = (n, ch, okFn) => {
    let placed = 0, tries = 0;
    while (placed < n && tries++ < n * 60) {
      const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
      if (okFn(x, y)) { set(x, y, ch); placed++; }
    }
  };
  scatter(30, 'T', openGround);
  scatter(5, 'r', openGround);
  scatter(6, 'b', (x, y) => openGround(x, y) && chebC(x, y) >= 6);
  scatter(4, 'y', (x, y) => openGround(x, y) && chebC(x, y) >= 6);
  scatter(7, 'w', (x, y) => at(x, y) === '.' && chebC(x, y) > 3);
  for (const [hx, hy] of [[cx - 4, cy - 5], [cx - 3, cy - 5], [cx + 3, cy + 5], [cx + 4, cy + 5]]) {
    if (at(hx, hy) === '.') set(hx, hy, 'e');
  }
  if (at(board.x + 1, board.y + 1) === '.') set(board.x + 1, board.y + 1, 'c');
  let oaks = 0, oakTries = 0;
  while (oaks < 5 && oakTries++ < 2000) {
    const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
    if (at(x, y) === 'T' && chebC(x, y) >= 5) { set(x, y, 'O'); oaks++; }
  }
  // Lived-in dressing (final phase, Inc 7): the town's furniture —
  // fences by the gardens, a well off the green, lantern posts
  // along the streets, hay bales by the orchard, a signpost where
  // the street meets the lane. Props stand on plain grass only,
  // keep clear of the streets' hearts, the chest's ground, the
  // green, and each other — and they are solid country, like the
  // trees and rocks: nothing spawns on them (the spawn tables ask
  // for FLOOR), nothing walks through them, and no plot, path, or
  // fellowship ground is ever taken. World-gen only: the same seed
  // grows the same town, props and all, for every player.
  const props = [];
  const nearCh = (x, y, ch, d) => {
    for (let yy = y - d; yy <= y + d; yy++) for (let xx = x - d; xx <= x + d; xx++) if (at(xx, yy) === ch) return true;
    return false;
  };
  const propFree = (x, y) => {
    if (at(x, y) !== '.') return false;
    if (x === chest.x && y === chest.y) return false; // the chest stands here, though its tile is grass
    for (const q of props) if (Math.max(Math.abs(q[0] - x), Math.abs(q[1] - y)) < 3) return false;
    return true;
  };
  const placeProps = (n, ch, ok) => {
    let placed = 0, tries = 0;
    while (placed < n && tries++ < n * 200) {
      const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
      if (propFree(x, y) && ok(x, y)) { set(x, y, ch); props.push([x, y]); placed++; }
    }
  };
  placeProps(1, 'J', (x, y) => nearCh(x, y, 'd', 1) && chebC(x, y) >= 4 && chebC(x, y) <= 8); // the signpost first: its corner by the street is the town's landmark
  placeProps(3, 'F', (x, y) => nearCh(x, y, 'p', 2) && !nearCh(x, y, 'd', 1));
  placeProps(1, 'W', (x, y) => chebC(x, y) >= 5 && chebC(x, y) <= 8 && !nearCh(x, y, 'd', 1) && !nearCh(x, y, 'p', 1));
  placeProps(3, 'L', (x, y) => nearCh(x, y, 'd', 1) && chebC(x, y) > 3 && chebC(x, y) <= 12);
  placeProps(2, 'Y', (x, y) => (nearCh(x, y, 'o', 3) || nearCh(x, y, 'p', 2)) && !nearCh(x, y, 'd', 1));
  // A coin-flip mirror: same grammar, different handedness.
  if (rng() < 0.5) {
    for (const row of g) row.reverse();
    const flipX = (x) => W - 1 - x;
    green = { x: flipX(cx), y: cy };
    board = { x: flipX(board.x), y: board.y };
    chest = { x: flipX(chest.x), y: chest.y };
    for (const pl of plots) pl.x = W - (pl.x + PLOT_W);
  }
  return { grid: g, green, board, chest, plots, streetY };
}

// One new town's whole country as a single cloth (TERR_W × TERR_H):
// the wildland belt generated first — grass, forest patches, ponds,
// rocks, trees — with the town canvas stamped at its heart, then
// forage scattered by band: the Commons generous, the Wilds rarer,
// because forage follows the safety of the ground it grows in. The
// world's rim runs along the north, south, and east edges; the west
// edge meets the elder country belt-to-belt, unrimmed. Returns the
// canvas's landmarks in TERRITORY coordinates.
function generateTerritory(rng, character) {
  const W = TERR_W, H = TERR_H;
  const g = [];
  for (let y = 0; y < H; y++) g.push(new Array(W).fill('.'));
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) g[y][x] = c; };
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 'H' : g[y][x]);
  for (let x = 0; x < W; x++) { set(x, 0, 'H'); set(x, 1, 'H'); set(x, H - 1, 'H'); set(x, H - 2, 'H'); }
  for (let y = 0; y < H; y++) { set(W - 1, y, 'H'); set(W - 2, y, 'H'); }
  const patches = 5 + Math.floor(rng() * 3);
  for (let i = 0; i < patches; i++) {
    const fx = 3 + Math.floor(rng() * Math.max(1, W - 16)), fy = 4 + Math.floor(rng() * Math.max(1, H - 18));
    const fw = 7 + Math.floor(rng() * 6), fh = 7 + Math.floor(rng() * 6);
    for (let y = fy; y < fy + fh; y++) for (let x = fx; x < fx + fw; x++) {
      if (at(x, y) === '.') { set(x, y, 'f'); if (rng() < 0.5) set(x, y, 'T'); }
    }
  }
  const ponds = 1 + Math.floor(rng() * 2);
  for (let i = 0; i < ponds; i++) {
    const px = 3 + Math.floor(rng() * Math.max(1, W - 10)), py = 4 + Math.floor(rng() * Math.max(1, H - 10));
    for (let y = py; y < py + 3; y++) for (let x = px; x < px + 5; x++) if (rng() > 0.15 && at(x, y) === '.') set(x, y, '~');
  }
  const scatter = (n, ch, okFn) => {
    let placed = 0, tries = 0;
    while (placed < n && tries++ < n * 80) {
      const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
      if (okFn(x, y)) { set(x, y, ch); placed++; }
    }
  };
  scatter(Math.floor(W * H * 0.045), 'T', (x, y) => at(x, y) === '.');
  scatter(26, 'r', (x, y) => at(x, y) === '.');
  scatter(10, 'h', (x, y) => at(x, y) === '.');
  // The town canvas, stamped at the territory's heart.
  const cv = generateTownCanvas(rng, character);
  for (let ly = 0; ly < TOWN_H; ly++) for (let lx = 0; lx < TOWN_W; lx++) {
    g[BELT + ly][BELT + lx] = cv.grid[ly][lx];
  }
  // Forage by band — distance from the canvas, Chebyshev, as the
  // bands are measured everywhere else.
  const bandD = (x, y) => Math.max(
    Math.max(BELT - x, 0, x - (BELT + TOWN_W - 1)),
    Math.max(BELT - y, 0, y - (BELT + TOWN_H - 1))
  );
  const forage = (n, ch, dMax) => scatter(n, ch, (x, y) => at(x, y) === '.' && bandD(x, y) >= 1 && bandD(x, y) <= dMax);
  forage(14, 'b', COMMONS_D); forage(11, 'w', COMMONS_D); forage(11, 'y', COMMONS_D);
  forage(7, 'b', WILDS_D); forage(6, 'w', WILDS_D); forage(6, 'y', WILDS_D);
  // Great oaks in the near and middle country — the acorn's source.
  let oaks = 0, oakTries = 0;
  while (oaks < 5 && oakTries++ < 3000) {
    const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
    if (at(x, y) === 'T' && bandD(x, y) >= 1 && bandD(x, y) <= WILDS_D) { set(x, y, 'O'); oaks++; }
  }
  return {
    grid: g,
    green: { x: BELT + cv.green.x, y: BELT + cv.green.y },
    board: { x: BELT + cv.board.x, y: BELT + cv.board.y },
    chest: { x: BELT + cv.chest.x, y: BELT + cv.chest.y },
    plots: cv.plots.map((pl) => ({ x: BELT + pl.x, y: BELT + pl.y })),
    streetY: BELT + cv.streetY,
  };
}

// THE VALE, REBUILT (Dec 31, 2026). The founding country generated on
// the same pattern as every town that will ever be founded: a river
// territory — condensed canvas at its heart, the wide belt around it —
// plus the things that make it the Vale and no other place: the
// fellowship hollow in its eastern Commons, on the street's line,
// where two standing stones wait either side of the way to a walled
// nook, the Stone of the Promise beside the road, two notables in
// the Commons, five coppices planted deliberate, and its four named
// zones re-seeded — three in the Marches, and Troll's Hill spanning
// the hollow eastward to the rim, its lair on the open hill east of
// the nook, where any hero alone can stand before Boulderback (the
// lair once sat inside the nook, whose door opens only for two —
// Daniel found him unreachable, Dec 31, 2026; the nook keeps its
// treasure and its keeper trolls, but no alpha hides behind the
// fellowship door). Fixed seed: the
// rebuilt Vale is rolled once, here, and then it is data forever.
// The module feature markers (NOOK and friends) are moved as part of
// the generation — carveRoad reads the nook from them — and the same
// features are returned for persistence and later restoration.
const VALE_WORLD_SEED = 20261231;
function generateValeWorld(seed) {
  const rng = mulberry32(seed);
  const terr = generateTerritory(rng, 'river');
  const grid = terr.grid;
  const W = TERR_W, H = TERR_H;
  const set = (x, y, c) => { if (x >= 0 && y >= 0 && x < W && y < H) grid[y][x] = c; };
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? 'H' : grid[y][x]);
  // The world's west rim: the Vale is the first country, and its
  // belt's west edge is the edge of the world.
  for (let y = 0; y < H; y++) { set(0, y, 'H'); set(1, y, 'H'); }
  // -- the fellowship hollow, in the eastern Commons ----------------
  const streetY = terr.streetY;
  const hx = BELT + TOWN_W + 9;         // the stones' column
  const hy = streetY;                   // on the street's line
  const nook = { x0: hx + 4, y0: hy - 5, x1: hx + 12, y1: hy + 5 };
  const gate = { x: hx + 3, y: hy };
  const stones = [{ x: hx, y: hy - 3 }, { x: hx, y: hy + 3 }];
  const stone = { x: hx - 3, y: hy };   // the Stone of the Promise
  // Hollow earth under the stones and the way.
  for (let y = hy - 4; y <= hy + 4; y++) for (let x = hx - 3; x <= hx + 3; x++) {
    if (['.', 'f', 'T'].includes(at(x, y))) set(x, y, 'h');
  }
  for (const s of stones) set(s.x, s.y, 'S');
  // The nook: a tree wall on the gate's column, rock around the rest,
  // hollow earth within. Its treasure waits for fellowship; the
  // alpha troll's lair is NOT here — it crowns the open hill east.
  for (let y = nook.y0 - 1; y <= nook.y1 + 1; y++) set(gate.x, y, 'T');
  set(gate.x, gate.y, 'G');
  for (let y = nook.y0; y <= nook.y1; y++) for (let x = nook.x0; x <= nook.x1; x++) {
    if (y === nook.y0 || y === nook.y1 || x === nook.x1) set(x, y, 'H');
    else set(x, y, 'h');
  }
  // The features move BEFORE the road is carved: carveRoad refuses
  // the nook by the module markers, and the road must not enter it.
  NOOK.x0 = nook.x0; NOOK.y0 = nook.y0; NOOK.x1 = nook.x1; NOOK.y1 = nook.y1;
  GATE_TILE.x = gate.x; GATE_TILE.y = gate.y;
  STONES[0].x = stones[0].x; STONES[0].y = stones[0].y;
  STONES[1].x = stones[1].x; STONES[1].y = stones[1].y;
  STONE_POS.x = stone.x; STONE_POS.y = stone.y;
  VILLAGE.x = terr.green.x; VILLAGE.y = terr.green.y;
  // A road from the town's east edge to the Stone's feet.
  carveRoad(grid, W, H, { x: BELT + TOWN_W - 1, y: streetY }, { x: stone.x, y: stone.y });
  // -- the zones, re-seeded ------------------------------------------
  const zoneRects = [
    { x0: 118, y0: 3, x1: 140, y1: 15, lair: { x: 129, y: 9 } },           // Goblin Warrens, NE marches
    { x0: 3, y0: 126, x1: 16, y1: 148, lair: { x: 9, y: 137 } },           // Wolfwood, SW marches
    { x0: 66, y0: 144, x1: 88, y1: 158, lair: { x: 77, y: 151 } },         // Hollow Webs, S marches
    { x0: hx - 2, y0: hy - 6, x1: W - 3, y1: hy + 6, lair: { x: nook.x1 + 22, y: hy } }, // Troll's Hill: the hollow to the rim; the lair on open Marches ground east of the nook
  ];
  const valeZones = VALE_ZONES.map((z, i) => ({
    ...z, x0: zoneRects[i].x0, y0: zoneRects[i].y0, x1: zoneRects[i].x1, y1: zoneRects[i].y1,
    lair: { ...zoneRects[i].lair }, spawns: { ...z.spawns },
  }));
  // -- notables in the Commons, and the five coppices ----------------
  const bandD = (x, y) => Math.max(
    Math.max(BELT - x, 0, x - (BELT + TOWN_W - 1)),
    Math.max(BELT - y, 0, y - (BELT + TOWN_H - 1))
  );
  const nearHollow = (x, y) => x >= hx - 4 && x <= nook.x1 + 2 && y >= hy - 7 && y <= hy + 7;
  const notables = [];
  for (const def of NOTABLE_DEFS) {
    if (notables.length >= 2) break;
    let placed = null;
    for (let t = 0; t < 4000 && !placed; t++) {
      const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
      const d = bandD(x, y);
      if (d < 2 || d > COMMONS_D) continue;
      if (!FLOOR.has(at(x, y)) || at(x, y) === 'd') continue;
      if (nearHollow(x, y)) continue;
      if (Math.max(Math.abs(x - terr.green.x), Math.abs(y - terr.green.y)) < 7) continue;
      if (notables.some((n) => Math.max(Math.abs(x - n.x), Math.abs(y - n.y)) < 10)) continue;
      placed = { kind: def.kind, name: def.name, x, y };
    }
    if (placed) notables.push(placed);
  }
  let coppices = 0, cTries = 0;
  while (coppices < 5 && cTries++ < 4000) {
    const x = 2 + Math.floor(rng() * (W - 4)), y = 2 + Math.floor(rng() * (H - 4));
    const d = bandD(x, y);
    if (d < 3 || d > 12) continue;
    if (at(x, y) !== '.') continue;
    if (nearHollow(x, y)) continue;
    if (notables.some((n) => Math.max(Math.abs(x - n.x), Math.abs(y - n.y)) < 3)) continue;
    set(x, y, 'y');
    coppices++;
  }
  return {
    grid, green: terr.green, board: terr.board, chest: terr.chest, plots: terr.plots, streetY,
    features: {
      village: { x: terr.green.x, y: terr.green.y },
      stone: { ...stone }, stones: stones.map((s) => ({ ...s })), gate: { ...gate }, nook: { ...nook },
    },
    zones: valeZones, notables,
  };
}

// Carve a road across a composed grid: least-cost path (Dijkstra over
// tile costs — open ground is cheap, trees are cleared, water is
// bridged, hills are cut through) from `from` to `to`. Plots, the
// orchard, buildings, the stones, the gate, and the troll's nook are
// never carved. Mutates the grid; returns true when a road was laid.
function carveRoad(grid, w, h, from, to) {
  const cost = (t) => {
    if (t === 'd' || t === '=') return 1;
    if (t === '.' || t === 'w') return 2;
    if (t === 'f' || t === 'h') return 3;
    if (t === 'T' || t === 'O' || t === 'b' || t === 'e' || t === 'r' || t === 'c') return 5;
    if (t === 'H') return 7;
    if (t === '~') return 9;
    return Infinity;
  };
  const key = (x, y) => y * w + x;
  const dist = new Map([[key(from.x, from.y), 0]]);
  const prev = new Map();
  const heap = [[0, from.x, from.y]];
  const push = (e) => {
    heap.push(e);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, x, y] = pop();
    if (d > (dist.get(key(x, y)) ?? Infinity)) continue;
    if (x === to.x && y === to.y) break;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      if (nx >= NOOK.x0 && nx <= NOOK.x1 && ny >= NOOK.y0 && ny <= NOOK.y1) continue;
      const c = cost(grid[ny][nx]);
      if (!Number.isFinite(c)) continue;
      const nd = d + c, k = key(nx, ny);
      if (nd < (dist.get(k) ?? Infinity)) { dist.set(k, nd); prev.set(k, [x, y]); push([nd, nx, ny]); }
    }
  }
  if (!prev.has(key(to.x, to.y))) return false;
  let cur = [to.x, to.y];
  while (cur) {
    const [x, y] = cur;
    const t = grid[y][x];
    if (t === '~') grid[y][x] = '=';
    else if (t !== 'd' && t !== '=') grid[y][x] = 'd';
    cur = prev.get(key(x, y));
  }
  return true;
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
    // Item 46 (Daniel, Jan 1, 2027): the graceful-update trigger's
    // credential. Empty means the door does not exist at all.
    updateToken: overrides.updateToken ?? '',
    pulseDangerMs: overrides.pulseDangerMs ?? PULSE_DANGER_MS,
    pulseRecheckMs: overrides.pulseRecheckMs ?? PULSE_RECHECK_MS,
    pulseDeferCapMs: overrides.pulseDeferCapMs ?? PULSE_DEFER_CAP_MS,
    resumeGraceMs: overrides.resumeGraceMs ?? RESUME_GRACE_MS,
    gateHoldMs: overrides.gateHoldMs ?? GATE_HOLD_MS,
    gateOpenMs: overrides.gateOpenMs ?? GATE_OPEN_MS,
    ticketTtlMs: overrides.ticketTtlMs ?? TICKET_TTL_MS,
    growMs: overrides.growMs ?? 30 * 3600_000, // one growth stage ≈ 30 h; grown ≈ 2½ days of WATERED growth
    // The garden law's water: a planting grows only while it has
    // water. One deep drink (a single square, watered by hand) lasts
    // a day; watering the whole garden at once gives every plant a
    // shorter drink; a fresh planting starts with damp soil. A dry
    // plant's growth pauses — it never wilts and never dies.
    waterSpanMs: overrides.waterSpanMs ?? 24 * 3600_000, // a deep drink
    waterAllSpanMs: overrides.waterAllSpanMs ?? 12 * 3600_000, // the whole garden at once
    plantWaterMs: overrides.plantWaterMs ?? 1 * 3600_000, // the damp soil a seed is planted into
    produceMs: overrides.produceMs ?? 8 * 3600_000, // a thriving grown plant yields on this timer
    ripenMs: overrides.ripenMs ?? 15 * 60_000, // orchard fruit ripens again
    treeFruitMs: overrides.treeFruitMs ?? 20 * 60_000, // a planted tree fruits again for a hero (item 64)
    forageRegrowMs: overrides.forageRegrowMs ?? { berries: FORAGE.berries.regrowMs, flowers: FORAGE.flowers.regrowMs, sapling: FORAGE.sapling.regrowMs, arrow: FORAGE.arrow.regrowMs },
    authorCredIds: overrides.authorCredIds ?? [],
    // Sponsored notices, paid properly: Stripe Checkout when the host
    // has configured it (a secret key, a webhook secret, a price in
    // cents — all from the environment, never the code). Without
    // them, approvals wait for the author's own mark. Tests inject a
    // stub client; nothing here ever holds a real key in the repo.
    stripeSecretKey: overrides.stripeSecretKey ?? null,
    stripeWebhookSecret: overrides.stripeWebhookSecret ?? null,
    adPriceCents: overrides.adPriceCents ?? null,
    stripeClient: overrides.stripeClient ?? null,
    projectGoal: overrides.projectGoal ?? PROJECT.goal,
    xpNeedFn: overrides.xpNeedFn ?? null, // tests may flatten the level curve
    darkTickMs: overrides.darkTickMs ?? DARK_TICK_MS,
    presenceLightMs: overrides.presenceLightMs ?? PRESENCE_LIGHT_MS,
    killLightMs: overrides.killLightMs ?? KILL_LIGHT_MS,
    alphaPeaceMs: overrides.alphaPeaceMs ?? ALPHA_PEACE_MS,
  };
  const needFor = (level) => (cfg.xpNeedFn ? cfg.xpNeedFn(level) : xpNeed(level));

  // The Stripe client, when configured. A stub may be injected by
  // tests; a key with no price (or a price with no key) means
  // approvals cannot mint checkout links yet — the console says so.
  let stripe = cfg.stripeClient || null;
  if (!stripe && cfg.stripeSecretKey) {
    try { stripe = require('stripe')(cfg.stripeSecretKey); } catch { stripe = null; }
  }
  const stripeConfigured = () => !!stripe;
  const stripePriced = () => Number.isFinite(cfg.adPriceCents) && cfg.adPriceCents > 0;
  const stripeReady = () => stripeConfigured() && stripePriced();

  const store = new Store(cfg.dbPath);
  // Every live notice carries its private stats token; one that
  // went live before tokens existed (or by a direct seeding)
  // receives its token here, once.
  for (const a of store.liveAds()) {
    if (!a.stats_token) store.setStatsToken(a.id, crypto.randomBytes(18).toString('hex'));
  }
  // The barn project's record persists (its plaque still names the
  // builders), though the raising itself is retired — see the chest.
  let project = store.project(PROJECT.key, cfg.projectGoal);

  // -- the world: stored, permanent, growing -------------------------------
  // The world is data now. At first boot the Vale is founded on the
  // rebuilt pattern (generateValeWorld — the condensed canvas in its
  // own belted country, the fellowship hollow in its Commons) and
  // persisted; from then on the composed grid, the towns, their
  // plots, and the notables are read back from the database.
  // Generated once, never re-rolled. A world stored before the
  // rebuild is remade once by rebuildVale() below.
  const world = { w: TERR_W, h: TERR_H, towns: [], plots: [], notables: [] };
  let terrain = { grid: [], str: '' };
  const tileAt = (x, y) => (x < 0 || y < 0 || x >= world.w || y >= world.h ? 'H' : terrain.grid[y][x]);
  function rebuildTerrainStr() { terrain.str = terrain.grid.map((r) => r.join('')).join(''); }
  function persistWorld() {
    store.setWorldMeta('grid', terrain.str);
    store.setWorldMeta('w', world.w);
    store.setWorldMeta('h', world.h);
  }
  // The Vale's fixed features live in module-level markers the whole
  // server reads (VILLAGE, STONE_POS, STONES, GATE_TILE, NOOK,
  // PLOT_ANCHORS). Founding and loading move them IN PLACE, so every
  // closure and every test that destructured them sees the one true
  // world. `features` is the persisted shape (world_meta
  // 'vale_features'); valePlots re-points the plot anchors.
  function syncValeFeatures(features, valePlots) {
    if (features) {
      VILLAGE.x = features.village.x; VILLAGE.y = features.village.y;
      STONE_POS.x = features.stone.x; STONE_POS.y = features.stone.y;
      STONES[0].x = features.stones[0].x; STONES[0].y = features.stones[0].y;
      STONES[1].x = features.stones[1].x; STONES[1].y = features.stones[1].y;
      GATE_TILE.x = features.gate.x; GATE_TILE.y = features.gate.y;
      NOOK.x0 = features.nook.x0; NOOK.y0 = features.nook.y0;
      NOOK.x1 = features.nook.x1; NOOK.y1 = features.nook.y1;
    }
    if (valePlots) {
      PLOT_ANCHORS.length = 0;
      for (const pl of valePlots) PLOT_ANCHORS.push([pl.x, pl.y]);
    }
  }
  function foundVale() {
    const v = generateValeWorld(VALE_WORLD_SEED);
    terrain = { grid: v.grid, str: '' };
    rebuildTerrainStr();
    world.w = TERR_W; world.h = TERR_H;
    const town = {
      id: 1, name: 'The Vale', cx: v.green.x, cy: v.green.y, ox: BELT, oy: BELT, w: TOWN_W, h: TOWN_H,
      character: 'vale', seed: VALE_WORLD_SEED, chest_x: v.chest.x, chest_y: v.chest.y,
      board_x: v.board.x, board_y: v.board.y, road_x: BELT + TOWN_W - 1, road_y: v.streetY,
      created_at: Date.now(), created_for: null,
      // The founding country: canvas plus its belt, measured like
      // every town's since the garden round — and since the rebuild,
      // the Vale takes the same measure as them all.
      tox: 0, toy: 0, tw: TERR_W, th: TERR_H,
    };
    store.transaction(() => {
      persistWorld();
      store.addTown(town);
      v.plots.forEach((pl, i) => store.addPlot(i, 1, pl.x, pl.y));
      for (const n of v.notables) store.addNotable(1, n.kind, n.name, n.x, n.y);
      store.setWorldMeta('vale_v2', '1');
      store.setWorldMeta('vale_v3', '1');
      store.setWorldMeta('vale_features', JSON.stringify(v.features));
      store.setWorldMeta('vale_zones', JSON.stringify(v.zones));
    });
    world.towns = store.allTowns();
    world.plots = store.allPlots();
    world.notables = store.allNotables();
    syncValeFeatures(v.features, world.plots);
  }
  function loadWorld() {
    const gridStr = store.worldMeta('grid');
    if (!gridStr) { foundVale(); return; }
    world.w = Number(store.worldMeta('w')) || WORLD_W;
    world.h = Number(store.worldMeta('h')) || WORLD_H;
    const grid = [];
    for (let y = 0; y < world.h; y++) grid.push(gridStr.slice(y * world.w, (y + 1) * world.w).split(''));
    terrain = { grid, str: gridStr };
    world.towns = store.allTowns();
    world.plots = store.allPlots();
    world.notables = store.allNotables();
    const valePlots = world.plots.filter((pl) => pl.town_id === 1);
    let features = null;
    try { features = JSON.parse(store.worldMeta('vale_features') || 'null'); } catch { features = null; }
    syncValeFeatures(features, valePlots);
  }
  loadWorld();

  // -- the rebuild: an old country, remade once -------------------------
  // A stored world with no vale_v2 mark predates the rebuild. It is
  // remade here, once, on the new pattern — Daniel's word was that
  // nothing in the old shape has to stick. What carries over is the
  // HEROES, whole: every homestead's owner is re-homed on a new plot
  // (old owners in old plot order, new plots in founding order,
  // home names kept), each plot planting is re-set on its owner's
  // new plot at the same square within the plot, with its kind and
  // its whole garden keeping (growth, anchor, water, last yield)
  // intact, and wild plantings of the old country return to their
  // planters' pouches as seed — the ground they grew in is gone, the
  // seed is not. Every hero's remembered country and saved
  // standing-place are wiped with the old shape (the store's wipe
  // does that part): fresh dark over new country.
  if (store.worldMeta('grid') && !store.worldMeta('vale_v2')) {
    const oldPlots = new Map(world.plots.map((pl) => [pl.plot_id, pl]));
    const oldHomes = store.allHomesteads();
    const oldPlantings = store.allPlantings();
    const ownerOfOldPlot = new Map(oldHomes.map((h) => [h.plot_id, h.owner_id]));
    store.wipeWorldForRebuild();
    foundVale();
    const newPlots = world.plots.filter((pl) => pl.town_id === 1);
    const newPlotOfOwner = new Map();
    const seedBack = (pl) => {
      if (pl.planter_id != null && store.getPlayer(pl.planter_id)) {
        store.addSeed(pl.planter_id, pl.type, 1);
      }
    };
    store.transaction(() => {
      [...oldHomes].sort((a, b) => a.plot_id - b.plot_id).forEach((h, i) => {
        const np = newPlots[i];
        if (!np) return;
        store.claimPlot(np.plot_id, h.owner_id);
        if (h.home_name) store.setHomeName(np.plot_id, h.home_name);
        newPlotOfOwner.set(h.owner_id, np);
      });
      const taken = new Set();
      for (const pl of oldPlantings) {
        if (pl.plot_id < 0) { seedBack(pl); continue; }
        const op = oldPlots.get(pl.plot_id);
        const owner = ownerOfOldPlot.get(pl.plot_id);
        const np = owner != null ? newPlotOfOwner.get(owner) : null;
        if (!op || !np) { seedBack(pl); continue; }
        let tx = np.x + (pl.x - op.x), ty = np.y + (pl.y - op.y);
        const inPlot = tx >= np.x && tx < np.x + PLOT_W && ty >= np.y && ty < np.y + PLOT_H;
        if (!inPlot || taken.has(tx + ',' + ty)) {
          let spot = null;
          outer: for (let yy = np.y; yy < np.y + PLOT_H; yy++) for (let xx = np.x; xx < np.x + PLOT_W; xx++) {
            if (!taken.has(xx + ',' + yy)) { spot = [xx, yy]; break outer; }
          }
          if (!spot) { seedBack(pl); continue; }
          [tx, ty] = spot;
        }
        taken.add(tx + ',' + ty);
        const nid = store.addPlanting(np.plot_id, tx, ty, pl.type, pl.planted_at).id;
        store.setPlantingGarden(nid, {
          planterId: pl.planter_id ?? owner, homeTownId: 1,
          growthMs: pl.growth_ms || 0, anchorAt: pl.anchor_at || pl.planted_at,
          waterUntil: pl.water_until || 0, lastYieldAt: pl.last_yield_at || pl.planted_at,
        });
        if (pl.last_watered_at) {
          store.drinkPlanting(nid, pl.growth_ms || 0, pl.anchor_at || pl.planted_at, pl.water_until || 0, pl.last_watered_at);
        }
      }
    });
  }

  // -- the doubling: the country grows (item 10) -----------------------
  // Daniel's word (Dec 31, 2026): double the land around the town.
  // The belt goes 44 -> 62 and the Vale is remade once on the new
  // measure, with the rebuild's carry-over discipline, whole: heroes
  // keep everything (level, standing, boons, gear, pouch, overflow);
  // homesteads are re-homed in order, home names kept; plot
  // plantings are re-set square-for-square with their whole garden
  // keeping; wild plantings return to their planters' pouches as
  // seed; a fallen bundle's goods return to its owner's pouch (the
  // ground it waited on is gone; the goods are not); the Vale's
  // Tending — the town's own total — carries to the new town row;
  // the chest's contents and ledger (town 1) ride through the wipe
  // as they did before. Remembered country and standing-places are
  // wiped with the old shape: fresh dark over new country, said
  // plainly. The zones re-seed in the new Marches, Boulderback on
  // his open hill. Towns founded beyond the Vale: there are none
  // yet in the living world, and the wipe's terms are the rebuild's
  // own — a founded town's chest and ledger for towns other than
  // the Vale do not survive a remaking of the world.
  if (store.worldMeta('grid') && !store.worldMeta('vale_v3')) {
    const oldPlots = new Map(world.plots.map((pl) => [pl.plot_id, pl]));
    const oldHomes = store.allHomesteads();
    const oldPlantings = store.allPlantings();
    const ownerOfOldPlot = new Map(oldHomes.map((h) => [h.plot_id, h.owner_id]));
    const valeTending = (store.allTowns().find((t) => t.id === 1) || {}).tending || 0;
    const oldBundles = store.allBundles();
    store.wipeWorldForRebuild();
    foundVale();
    if (valeTending) store.setTending(1, valeTending);
    const newPlots = world.plots.filter((pl) => pl.town_id === 1);
    const newPlotOfOwner = new Map();
    const seedBack = (pl) => {
      if (pl.planter_id != null && store.getPlayer(pl.planter_id)) {
        store.addSeed(pl.planter_id, pl.type, 1);
      }
    };
    store.transaction(() => {
      // Fallen bundles: their goods go home to their owners.
      const bundleOwners = new Set();
      for (const b of oldBundles) {
        bundleOwners.add(b.owner_id);
        if (!store.getPlayer(b.owner_id)) continue;
        for (const [item, qty] of Object.entries(b.contents || {})) {
          if (!qty || qty <= 0) continue;
          if (PLANT_TYPES.includes(item)) store.addSeed(b.owner_id, item, qty);
          else store.addStack(b.owner_id, item, qty);
        }
      }
      for (const oid of bundleOwners) store.delBundlesOf(oid);
      [...oldHomes].sort((a, b) => a.plot_id - b.plot_id).forEach((h, i) => {
        const np = newPlots[i];
        if (!np) return;
        store.claimPlot(np.plot_id, h.owner_id);
        if (h.home_name) store.setHomeName(np.plot_id, h.home_name);
        newPlotOfOwner.set(h.owner_id, np);
      });
      const taken = new Set();
      for (const pl of oldPlantings) {
        if (pl.plot_id < 0) { seedBack(pl); continue; }
        const op = oldPlots.get(pl.plot_id);
        const owner = ownerOfOldPlot.get(pl.plot_id);
        const np = owner != null ? newPlotOfOwner.get(owner) : null;
        if (!op || !np) { seedBack(pl); continue; }
        let tx = np.x + (pl.x - op.x), ty = np.y + (pl.y - op.y);
        const inPlot = tx >= np.x && tx < np.x + PLOT_W && ty >= np.y && ty < np.y + PLOT_H;
        if (!inPlot || taken.has(tx + ',' + ty)) {
          let spot = null;
          outer: for (let yy = np.y; yy < np.y + PLOT_H; yy++) for (let xx = np.x; xx < np.x + PLOT_W; xx++) {
            if (!taken.has(xx + ',' + yy)) { spot = [xx, yy]; break outer; }
          }
          if (!spot) { seedBack(pl); continue; }
          [tx, ty] = spot;
        }
        taken.add(tx + ',' + ty);
        const nid = store.addPlanting(np.plot_id, tx, ty, pl.type, pl.planted_at).id;
        store.setPlantingGarden(nid, {
          planterId: pl.planter_id ?? owner, homeTownId: 1,
          growthMs: pl.growth_ms || 0, anchorAt: pl.anchor_at || pl.planted_at,
          waterUntil: pl.water_until || 0, lastYieldAt: pl.last_yield_at || pl.planted_at,
        });
        if (pl.last_watered_at) {
          store.drinkPlanting(nid, pl.growth_ms || 0, pl.anchor_at || pl.planted_at, pl.water_until || 0, pl.last_watered_at);
        }
      }
    });
  }

  // -- the garden law arrives: the old plantings, settled in place ----
  // Plantings kept under the old law stored a planting time and a
  // sum of watering gifts, and their growth was the two added
  // together. The new keeping settles each one at exactly the growth
  // the old law had given it — same plant, same ground, same stage —
  // pours it a fresh drink, and names its planter (its plot's
  // keeper) and its home town. Runs once, marked in world_meta; a
  // world already under the new law is never touched again.
  if (!store.worldMeta('garden_v2')) {
    const migNow = Date.now();
    const townOfPlot = new Map(world.plots.map((pl) => [pl.plot_id, pl.town_id]));
    const ownerOfPlot = new Map(store.allHomesteads().map((h) => [h.plot_id, h.owner_id]));
    store.transaction(() => {
      for (const pl of store.allPlantings()) {
        const growth = Math.max(0, Math.min(2 * cfg.growMs, migNow - pl.planted_at + (pl.water_bonus_ms || 0)));
        store.setPlantingGarden(pl.id, {
          planterId: pl.plot_id >= 0 ? (ownerOfPlot.get(pl.plot_id) ?? null) : (pl.planter_id ?? null),
          homeTownId: pl.plot_id >= 0 ? (townOfPlot.get(pl.plot_id) ?? null) : (pl.home_town_id ?? null),
          growthMs: growth, anchorAt: migNow,
          waterUntil: migNow + cfg.waterSpanMs, lastYieldAt: migNow,
        });
      }
      store.setWorldMeta('garden_v2', '1');
    });
  }

  // Plot lookup over the whole growing world (the Vale's plots are
  // ids 0..23; each new town adds its own ring of 24).
  function plotIdAt(x, y) {
    // The rebuilt tile index answers in O(1) (round 2); plots
    // never overlap, so one tile names at most one plot.
    if (x < 0 || y < 0) return -1;
    return plotByTile.get(LK(x, y)) ?? -1;
  }
  // The town a point stands in (canvas plus a small margin), or '' for
  // the wilds between towns.
  function townNameAt(x, y) {
    for (const t of world.towns) {
      if (x >= t.ox - 2 && x < t.ox + t.w + 2 && y >= t.oy - 2 && y < t.oy + t.h + 2) return t.name;
    }
    return '';
  }

  // The town whose COUNTRY a point stands in — canvas and belt
  // alike belong to their town, belt-to-belt, so every tile of the
  // world has a home town (the world's rim rock aside). A wild
  // planting derives its home town from its coordinates this way.
  function homeTownAt(x, y) {
    for (const t of world.towns) {
      const tox = t.tox ?? t.ox, toy = t.toy ?? t.oy, tw = t.tw ?? t.w, th = t.th ?? t.h;
      if (x >= tox && x < tox + tw && y >= toy && y < toy + th) return t;
    }
    return null;
  }
  // Distance from a town's canvas, Chebyshev: 0 on the canvas
  // itself, then outward through the belt's bands.
  function bandDistToCanvas(t, x, y) {
    const dx = Math.max(t.ox - x, 0, x - (t.ox + t.w - 1));
    const dy = Math.max(t.oy - y, 0, y - (t.oy + t.h - 1));
    return Math.max(dx, dy);
  }
  // Which band of its home country a point stands in: 'town' on the
  // canvas, then commons / wilds / marches through the belt. (In the
  // Vale every tile is 'town' — its country is all canvas, the old
  // measure; its named zones are its marches in spirit.)
  function bandOf(x, y) {
    const t = homeTownAt(x, y);
    if (!t) return '';
    const d = bandDistToCanvas(t, x, y);
    if (d === 0) return 'town';
    if (d <= COMMONS_D) return 'commons';
    if (d <= WILDS_D) return 'wilds';
    return 'marches';
  }

  // The distance gradient (item 9, Dec 31, 2026): the farther from
  // home, the harder the country bites. A beast's strength is set
  // by the band it stands in when it rises — the Commons gentle,
  // the Wilds as they ever were, the Marches sturdier, harder-
  // hitting, and worth more standing. Alphas scale on top of their
  // zones, as they always have. Country beyond any town's claim
  // counts as Marches: the deep wilds are deep.
  const BAND_SCALE = {
    town: { hp: 0.8, atk: 0.8, xp: 0.9 },
    commons: { hp: 0.8, atk: 0.8, xp: 0.9 },
    wilds: { hp: 1, atk: 1, xp: 1 },
    marches: { hp: 1.35, atk: 1.35, xp: 1.25 },
    '': { hp: 1.35, atk: 1.35, xp: 1.25 },
  };
  function bandScaleAt(x, y) { return BAND_SCALE[bandOf(x, y)] || BAND_SCALE.marches; }
  // Stamp a monster body with its home band's strength: hit points
  // (before the alpha multiplier), bite, and the standing it is
  // worth. Called at spawn and again when a kill re-homes the body.
  function applyBandScale(m, spec, x, y) {
    const bs = bandScaleAt(x, y);
    const alphaMul = m.alpha ? (m.kind === 3 ? 2 : 3) : 1;
    m.maxHp = Math.max(1, Math.round(spec.hp * bs.hp)) * alphaMul;
    m.atk = Math.max(1, Math.round(spec.atk * bs.atk));
    m.xpMul = bs.xp;
  }
  // How many heroes currently stand in a zone's country — the
  // company the country provides for (item 14).
  function heroesInZone(z) {
    let n = 0;
    for (const q of players.values()) if (q.x >= z.x0 && q.x < z.x1 + 1 && q.y >= z.y0 && q.y < z.y1 + 1) n++;
    return n;
  }

  // -- wilderness zones ------------------------------------------------------
  // Named country, persisted for generated towns (world_meta 'zones'),
  // constant for the Vale. A zone's lair is resolved onto real floor
  // near its rolled point when the zone is built.
  function resolveLair(z) {
    const { x, y } = z.lair;
    for (let r = 0; r < 8; r++)
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const tx = x + dx, ty = y + dy;
        if (tx < z.x0 || tx > z.x1 || ty < z.y0 || ty > z.y1) continue;
        const t = tileAt(tx, ty);
        if (FLOOR.has(t) && t !== 'd' && t !== '=') return { x: tx, y: ty };
      }
    return { x, y };
  }
  let zones = [];
  function buildZones() {
    // The Vale's zones are the constant's names on the FOUNDED
    // world's rects (world_meta 'vale_zones', written at founding):
    // since the rebuild the Vale is generated, so its zones live
    // where its generator seeded them. The bare constant stands for
    // a world founded before that persistence existed.
    let valeZones = VALE_ZONES;
    try {
      const vz = JSON.parse(store.worldMeta('vale_zones') || 'null');
      if (Array.isArray(vz) && vz.length === VALE_ZONES.length) valeZones = vz;
    } catch { /* the constant stands */ }
    // Spawn TABLES are balance, and balance lives in the code: a
    // founded world's Vale zones keep their persisted shape (rects,
    // lairs, names), but their spawn counts are reconciled to the
    // constant at every boot, so a density ruling (item 13) reaches
    // existing worlds without a rebuild.
    valeZones.forEach((z, i) => { if (VALE_ZONES[i]) z.spawns = { ...VALE_ZONES[i].spawns }; });
    zones = valeZones.map((z) => ({ ...z, lair: { ...z.lair }, spawns: { ...z.spawns } }));
    let stored = [];
    try { stored = JSON.parse(store.worldMeta('zones') || '[]'); } catch { stored = []; }
    for (const z of stored) zones.push(z);
    for (const z of zones) z.lair = resolveLair(z);
    // The Boulderback correction (Dec 31, 2026): worlds founded
    // before it carry the troll alpha's lair inside the fellowship
    // nook, where no solo hero can ever stand. If a Vale lair sits
    // in the nook, lift it onto the open hill east of the hollow
    // and write the Vale's zones back — a one-time seating fix,
    // silent thereafter.
    let reseated = false;
    for (let i = 0; i < VALE_ZONES.length && i < zones.length; i++) {
      const z = zones[i];
      if (z.alphaKind === 3 && inNook(z.lair.x, z.lair.y)) {
        z.lair = resolveLair({ ...z, lair: { x: NOOK.x1 + 22, y: GATE_TILE.y } });
        reseated = true;
      }
    }
    if (reseated) {
      try { store.setWorldMeta('vale_zones', JSON.stringify(zones.slice(0, VALE_ZONES.length))); } catch { /* the seat is re-derived next boot */ }
    }
  }
  function persistZones() {
    store.setWorldMeta('zones', JSON.stringify(zones.slice(VALE_ZONES.length)));
  }
  buildZones();
  const zoneAt = (x, y) => zones.find((z) => x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1) || null;
  const zoneNameAt = (x, y) => { const z = zoneAt(x, y); return z ? z.name : ''; };

  // Note: existing worlds are NOT re-dressed with coppices by the
  // game — the migration law (Phase B) keeps a founded world's
  // terrain byte-identical, and coppices otherwise grow only in
  // country generated from now on: fresh worlds and every newly
  // founded town's lands. One deliberate exception, by Daniel's hand
  // (Dec 31, 2026): five coppices were planted in the founding Vale's
  // stored terrain as a one-time edit (scripts/plant-vale-coppices.js),
  // so Vale heroes can cut shafts like everyone else.

  // World objects that stand ON the land rather than in the terrain:
  // every town's community chest, and the notables of the wilds. They
  // are solid to walk into, and the client draws them from the
  // welcome payload — so the Vale's own terrain string never changes.
  const objSolids = new Set();
  const objList = []; // [kindCode, x, y, name] — kindCode per OBJ_KIND
  const OBJ_KIND = { chest: 0, tower: 1, ruin: 2, chapel: 3, quarry: 4, watch: 5, lair: 6, stone: 7, bundle: 8, lantern: 9 };
  // Standing objects change rarely — a bundle falls, a bundle is
  // gathered — but every connected hero must see it when it does:
  // the object list otherwise travels only in the welcome packet
  // and at a founding, so a fallen bundle stayed invisible to
  // -- the Tending ---------------------------------------------------
  // What elders pour, towns wear (Daniel's Tending, Dec 31, 2026).
  // A town's Tending total dresses it at thresholds, permanently,
  // out of the systems that already exist: lantern posts on the
  // green (a new object kind, and true lamps in the darkness),
  // flower beds, new trees, a commons forage garden by the green
  // that anyone may gather from, and at the grand mark a second,
  // wider ring of all of it. The dressing is a function of the
  // town's heart and its total alone — applied when a pour crosses
  // a threshold, and re-applied at boot, so a rebuilt world wears
  // its towns' tending again. Spots that fall on anything but open
  // grass are simply skipped: the town grows where it can.
  const TENDING_TIERS = [
    { at: 50, name: 'lanterns on the green' },
    { at: 150, name: 'flower beds on the green' },
    { at: 400, name: 'new trees about the green' },
    { at: 800, name: 'a commons garden by the green' },
    { at: 1500, name: 'the grand tending' },
  ];
  const LANTERN_SPOTS = [[-3, 0], [3, 0], [0, -3], [0, 3]];
  const LANTERN_SPOTS_2 = [[-4, -4], [4, -4], [-4, 4], [4, 4]];
  const FLOWER_SPOTS = [[-4, -2], [-4, 2], [4, -2], [4, 2], [-2, -4], [2, -4], [-2, 4], [2, 4]];
  const TREE_SPOTS = [[-6, -3], [6, -3], [-6, 3], [6, 3], [-3, -6], [3, 6]];
  const COMMONS_SPOTS = [[-2, 2, 'b'], [2, 2, 'b'], [-3, 3, 'O'], [-3, 0, 'w'], [3, 0, 'w']];
  const FLOWER_SPOTS_2 = [[-5, -5], [5, -5], [-5, 5], [5, 5], [-7, 0], [7, 0], [0, -7], [0, 7], [-4, -4], [4, -4], [-4, 4], [4, 4]];
  const TREE_SPOTS_2 = [[-8, -2], [8, -2], [-8, 2], [8, 2]];
  function lanternSpots(town) {
    if ((town.tending || 0) < TENDING_TIERS[0].at) return [];
    const s = LANTERN_SPOTS.map(([dx, dy]) => [town.cx + dx, town.cy + dy]);
    if (town.tending >= TENDING_TIERS[4].at) for (const [dx, dy] of LANTERN_SPOTS_2) s.push([town.cx + dx, town.cy + dy]);
    return s;
  }
  function applyFlourishes(town) {
    const t = town.tending || 0;
    if (t < TENDING_TIERS[1].at) return false;
    let changed = false;
    const dress = (spots, ch) => {
      for (const [dx, dy] of spots) {
        const x = town.cx + dx, y = town.cy + dy;
        if (x < 0 || y < 0 || x >= world.w || y >= world.h) continue;
        if (terrain.grid[y][x] === '.') { terrain.grid[y][x] = ch; changed = true; }
      }
    };
    if (t >= 150) dress(FLOWER_SPOTS, 'w');
    if (t >= 400) dress(TREE_SPOTS, 'T');
    if (t >= 800) for (const [dx, dy, ch] of COMMONS_SPOTS) {
      const x = town.cx + dx, y = town.cy + dy;
      if (x < 0 || y < 0 || x >= world.w || y >= world.h) continue;
      if (terrain.grid[y][x] === '.') { terrain.grid[y][x] = ch; changed = true; }
    }
    if (t >= 1500) { dress(FLOWER_SPOTS_2, 'w'); dress(TREE_SPOTS_2, 'T'); }
    if (changed) { rebuildTerrainStr(); persistWorld(); }
    return changed;
  }

  // everyone already in the world, its owner included (Dec 31
  // playthrough-loop find). The bundle's light showed; its sack
  // and name did not.
  // Tile and cell keys are INTEGERS, never "x,y" strings (perf
  // round 2, Jan 2, 2027): the profile found a sixth of the whole
  // core in the hash builtins looking string keys up, ten times a
  // second, hundreds of heroes at a time. LK is a tile key on a
  // fixed stride of 8192 — the stride townGround already used —
  // never the world's own width, so a growing world can never
  // scramble a key. CELL24 keys a 24-tile spatial cell (the AOI
  // buckets, the forage cells — one scheme for all).
  const LK = (x, y) => y * 8192 + x;
  const CELL24 = (gx, gy) => (gx + 64) * 8192 + (gy + 64);

  function broadcastObjects() {
    const msg = JSON.stringify({ t: 'obj', obj: objList });
    for (const q of players.values()) if (q.ws.readyState === 1) q.ws.send(msg);
  }

  function rebuildObjects() {
    objSolids.clear();
    objList.length = 0;
    for (const t of world.towns) {
      objSolids.add(LK(t.chest_x, t.chest_y));
      objList.push([OBJ_KIND.chest, t.chest_x, t.chest_y, '']);
    }
    for (const n of world.notables) {
      objSolids.add(LK(n.x, n.y));
      objList.push([OBJ_KIND[n.kind] ?? OBJ_KIND.ruin, n.x, n.y, n.name]);
    }
    for (const z of zones) {
      objSolids.add(LK(z.lair.x, z.lair.y));
      objList.push([OBJ_KIND.lair, z.lair.x, z.lair.y, z.name, z.alphaKind]);
    }
    // The Stone of the Promise stands in the founding Vale alone —
    // one stone, one promise, no matter how far the world grows.
    objSolids.add(LK(STONE_POS.x, STONE_POS.y));
    objList.push([OBJ_KIND.stone, STONE_POS.x, STONE_POS.y, 'The Stone of the Promise']);
    // Fallen bundles lie where their heroes fell — NOT solid: a
    // bundle is picked up by standing on it, so heroes walk onto
    // its tile, never into it.
    for (const b of store.allBundles()) {
      objList.push([OBJ_KIND.bundle, b.x, b.y, b.owner_name]);
    }
    // Tending lanterns stand on the greens that earned them —
    // dressing, not furniture: never solid, never in the way.
    for (const t of world.towns) for (const [lx, ly] of lanternSpots(t)) objList.push([OBJ_KIND.lantern, lx, ly, '']);
  }
  rebuildObjects();
  const objSolidAt = (x, y) => objSolids.has(LK(x, y));
  const boardNear = (p) => world.towns.find((t) => distToTile(p, t.board_x, t.board_y) <= 1.75) || null;
  const chestNear = (p) => world.towns.find((t) => distToTile(p, t.chest_x, t.chest_y) <= 1.9) || null;
  const notableNear = (p) => world.notables.find((n) => distToTile(p, n.x, n.y) <= 1.9) || null;

  // Orchard ripening and forage readiness, derived from the composed
  // grid. Rebuilt (as a merge — existing timers survive) whenever the
  // world grows, so a new town's trees and bushes join the old ones.
  const orchardTiles = [];
  const ripeAt = new Map();
  const forageNodes = [];
  // Item 42, third fix: forage statics, rebuilt with the world —
  // feed rows and spatial cells (see rebuildDerived).
  let fgRows = [], forageCells = new Map(), fgCells = new Map();
  // Round 2: two more per-rebuild indexes. regionByX answers
  // "which town's country is this tile-x in" in O(1) — the seen
  // memory asks it for every tile of every hero's window. And
  // plotByTile answers plotIdAt without walking every plot in
  // the world for every hero's prompt, every tick.
  let regionByX = null;
  let plotByTile = new Map();
  const forageReady = new Map();
  // Forage is personal (item 14): a bush gives its gather to EACH
  // hero once per regrow window. The rest is per hero, held in
  // SESSION MEMORY ONLY — key "x,y" -> Map(hero id -> rested
  // until). Nothing is written to disk; a server restart simply
  // finds every bush heavy again, which harms no one. forageReady
  // above keeps its older, smaller job: the world-gen stagger
  // before a node first ripens.
  const forageRest = new Map();
  // Planted-tree fruit (item 64, Daniel, Jan 1, 2027): a grown,
  // watered tree bears acorns a hero can shake down — the same
  // forage law as the bushes: each hero gathers from each tree
  // once per regrow window, held in session memory like the
  // forage rest, keyed "pl<planting id>" -> hero id -> until.
  const treeRest = new Map();
  function treeFruitReadyFor(p, pl, now) {
    if (pl.type !== 'sapling' || stageOf(pl, now) < 2 || !isWatered(pl, now)) return false;
    const rest = treeRest.get(LK(pl.x, pl.y));
    return !rest || (rest.get(p.id) || 0) <= now;
  }
  function restTreeFor(p, pl, now) {
    const k = LK(pl.x, pl.y);
    let rest = treeRest.get(k);
    if (!rest) { rest = new Map(); treeRest.set(k, rest); }
    rest.set(p.id, now + cfg.treeFruitMs);
  }
  // The feed's version (buildState's shared loop has no viewer):
  // a wild row [x, y, typeIdx, stage, flags] shows fruit for the
  // viewer when it is a grown, watered tree this hero may shake.
  function treeFruitShowingFor(p, e, now) {
    if (e[2] !== 0 || e[3] < 2 || !(e[4] & 1)) return false;
    const rest = treeRest.get(LK(e[0], e[1]));
    return !rest || (rest.get(p.id) || 0) <= now;
  }
  function forageReadyFor(p, x, y, now) {
    const k = LK(x, y);
    if ((forageReady.get(k) ?? 0) > now) return false;
    const rest = forageRest.get(k);
    return !rest || (rest.get(p.id) ?? 0) <= now;
  }
  function rebuildDerived() {
    const t0 = Date.now();
    orchardTiles.length = 0;
    forageNodes.length = 0;
    fgRows = []; forageCells = new Map(); fgCells = new Map();
    for (let y = 0; y < world.h; y++) for (let x = 0; x < world.w; x++) {
      const t = terrain.grid[y][x];
      if (t === 'o') {
        orchardTiles.push({ x, y });
        const k = LK(x, y);
        if (!ripeAt.has(k)) ripeAt.set(k, t0 + Math.random() * cfg.ripenMs);
      }
      for (const type of FORAGE_TYPES) if (FORAGE[type].tile === t) {
        forageNodes.push({ x, y, type });
        const k = LK(x, y);
        if (!forageReady.has(k)) forageReady.set(k, t0 + Math.random() * 20_000);
      }
    }
    // Item 42, third fix (the profiler's verdict): forage nodes
    // are static between rebuilds, so their state-feed rows and
    // their spatial cells are built ONCE here. Before this, every
    // tick rebuilt the whole world's forage rows from scratch,
    // and forageNodeNear scanned every node in the world for
    // every hero's prompt — at 300 heroes those two habits alone
    // were a third of the server's whole CPU.
    fgRows = forageNodes.map((n) => [n.x, n.y, FORAGE_TYPES.indexOf(n.type)]);
    forageNodes.forEach((n, i) => {
      const k = CELL24(Math.floor(n.x / 24), Math.floor(n.y / 24));
      let a = forageCells.get(k); if (!a) forageCells.set(k, a = []);
      a.push(n);
      let b = fgCells.get(k); if (!b) fgCells.set(k, b = []);
      b.push(fgRows[i]);
    });
    regionByX = new Int16Array(world.w).fill(-1);
    for (let i = 0; i < world.towns.length; i++) {
      const a = Math.max(0, regionX0(i)), b = Math.min(regionX1(i), world.w);
      for (let x = a; x < b; x++) regionByX[x] = i;
    }
    plotByTile = new Map();
    for (const pl of world.plots)
      for (let y = pl.y; y < pl.y + PLOT_H; y++)
        for (let x = pl.x; x < pl.x + PLOT_W; x++) plotByTile.set(LK(x, y), pl.plot_id);
  }
  rebuildDerived();

  // -- the Darkness ---------------------------------------------------------
  // Light in the wilds is kept as a map of STAMPS: tile -> the moment
  // its lent light fades. Permanent light (town hearts, homestead
  // plots, the lamps at notables and the Stone) is computed into a
  // set, never stored per-tile; a hero's ring is computed from where
  // heroes stand. The dark tick (every couple of seconds) touches
  // only stamped tiles and the ground around living actors — never
  // the whole grid. Stamps persist in world_meta as [x, y, expiry]
  // triples, so a growing world (which changes its own width) can
  // never scramble them.
  const litUntil = new Map(); // tile key (LK) -> ms epoch when stamped light fades
  const alphaPeace = {}; // zone name -> ms epoch of its alpha's fall
  let permLit = new Set(); // tile keys that can never fall dark
  let darkDirty = false;
  let lastDarkSave = 0;
  let lastSeenSave = 0;
  let lastPosSave = 0;
  function rebuildPermLight() {
    permLit = new Set();
    const add = (x, y) => { if (x >= 0 && y >= 0 && x < world.w && y < world.h) permLit.add(LK(x, y)); };
    for (const t of world.towns) {
      // The heart: the green and everything a village keeps on it.
      for (let y = Math.floor(t.cy - HEART_R); y <= t.cy + HEART_R; y++)
        for (let x = Math.floor(t.cx - HEART_R); x <= t.cx + HEART_R; x++) {
          const dx = x + 0.5 - (t.cx + 0.5), dy = y + 0.5 - (t.cy + 0.5);
          if (dx * dx + dy * dy <= HEART_R * HEART_R) add(x, y);
        }
      add(t.chest_x, t.chest_y); add(t.board_x, t.board_y);
      // Tending lanterns are true lamps, like the notables'.
      for (const [lx, ly] of lanternSpots(t))
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) add(lx + dx, ly + dy);
    }
    // Every homestead plot and its apron: a home's light does not go out.
    for (const pl of world.plots)
      for (let y = pl.y - 1; y < pl.y + PLOT_H + 1; y++)
        for (let x = pl.x - 1; x < pl.x + PLOT_W + 1; x++) add(x, y);
    // Notables are small fixed lamps; so is the Stone.
    for (const n of world.notables)
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) add(n.x + dx, n.y + dy);
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) add(STONE_POS.x + dx, STONE_POS.y + dy);
  }
  rebuildPermLight();
  // Towns wear their Tending from the first moment: re-dress
  // every green at boot, so a rebuilt or restarted world shows
  // what its elders poured. (Lanterns and their light derive
  // from the totals directly, above; this is the terrain.)
  for (const t of world.towns) applyFlourishes(t);

  // -- no bad guys in town -------------------------------------------------
  // Daniel's law (Dec 31, 2026): town ground is absolute sanctuary.
  // For a belted town, town ground is its whole canvas — the belt
  // beyond, Commons and all, is country where monsters may wander.
  // For the founding measure (the Vale), it is the ground the
  // permanent light already keeps as the town's own: the heart
  // about the green, the chest and the board, and every homestead
  // plot with its apron. The set is derived from the world's stored
  // shape alone; nothing new is kept. Hostiles never spawn on it
  // (monsterSpawnPos refuses it), never step onto it (the bar in
  // moveMonsterAxis), never bite or chase across its border
  // (tickMonsters), and a hero standing on it is in no danger the
  // pulse need respect (inDanger).
  let townGround = new Set(); // tile keys (y * 8192 + x) no hostile may occupy
  function rebuildTownGround() {
    townGround = new Set();
    // Integer keys, not "x,y" strings (item 42): isTownGround is
    // called hundreds of thousands of times a second under load,
    // and a numeric Set key hashes far cheaper. The stride leaves
    // room for worlds up to 8192 tiles wide — a thousand heroes'
    // worth of country and more.
    const add = (x, y) => { if (x >= 0 && y >= 0 && x < world.w && y < world.h) townGround.add(y * 8192 + x); };
    for (const t of world.towns) {
      if (t.tw > t.w) {
        // A belted town: its canvas is its town ground.
        for (let y = t.oy; y < t.oy + t.h; y++)
          for (let x = t.ox; x < t.ox + t.w; x++) add(x, y);
      } else {
        // The founding measure: the heart, the chest, the board.
        for (let y = Math.floor(t.cy - HEART_R); y <= t.cy + HEART_R; y++)
          for (let x = Math.floor(t.cx - HEART_R); x <= t.cx + HEART_R; x++) {
            const dx = x + 0.5 - (t.cx + 0.5), dy = y + 0.5 - (t.cy + 0.5);
            if (dx * dx + dy * dy <= HEART_R * HEART_R) add(x, y);
          }
        add(t.chest_x, t.chest_y); add(t.board_x, t.board_y);
        // And every homestead of the town, with its apron.
        for (const pl of world.plots) {
          if (pl.town_id !== t.id) continue;
          for (let y = pl.y - 1; y < pl.y + PLOT_H + 1; y++)
            for (let x = pl.x - 1; x < pl.x + PLOT_W + 1; x++) add(x, y);
        }
      }
    }
  }
  rebuildTownGround();
  const isTownGround = (x, y) => townGround.has(y * 8192 + x);
  // Does a circle at (x, y) with radius r touch town ground? The
  // same circle-against-tiles geometry canStand uses, so the bar
  // and the collision agree about where a body stands.
  function circleOnTown(x, y, r) {
    const x0 = Math.floor(x - r), x1 = Math.floor(x + r);
    const y0 = Math.floor(y - r), y1 = Math.floor(y + r);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      if (!isTownGround(tx, ty)) continue;
      const cx = Math.max(tx, Math.min(x, tx + 1));
      const cy = Math.max(ty, Math.min(y, ty + 1));
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < r * r) return true;
    }
    return false;
  }
  // Any town ground within `rad` tiles (Chebyshev) of a point?
  function nearTownGround(x, y, rad) {
    const tx = Math.floor(x), ty = Math.floor(y);
    for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++)
      if (isTownGround(tx + dx, ty + dy)) return true;
    return false;
  }

  try {
    const now0 = Date.now();
    for (const [x, y, exp] of JSON.parse(store.worldMeta('dark') || '[]')) {
      if (exp > now0 && x >= 0 && y >= 0 && x < world.w && y < world.h) litUntil.set(LK(x, y), exp);
    }
    Object.assign(alphaPeace, JSON.parse(store.worldMeta('alphaPeace') || '{}'));
  } catch { /* a corrupt light record starts dark, never broken */ }
  function persistDark() {
    const now = Date.now();
    const rows = [];
    for (const [k, exp] of litUntil) {
      if (exp <= now || permLit.has(k)) continue;
      rows.push([k % 8192, Math.floor(k / 8192), exp]);
    }
    store.setWorldMeta('dark', JSON.stringify(rows));
    store.setWorldMeta('alphaPeace', JSON.stringify(alphaPeace));
    darkDirty = false;
  }
  // The one sparing widening of a hero's ring: Star-Sight's gift, a
  // boon's tool — as it was the Star-reader kit's tool before the
  // redesign folded the kits into their classes. Never a rank.
  const ringOf = (p) => (p.fx && p.fx.ring ? RING_R_STAR : RING_R);
  // -- the hero spatial index (perf round 2, Jan 2, 2027) --------
  // Several questions are asked of EVERY hero, every tick: who
  // stands near this monster (its bite, its quarry), whose light
  // reaches this tile, who stands near this hero (light pools).
  // Asked of the whole players map each time they cost
  // heroes × heroes — the round-2 profile's verdict: tickMonsters
  // and isLitAt atop the sheet, and a sixth of the core in the
  // hash builtins. The index buckets heroes into 8-tile cells
  // under INTEGER keys; a question visits only the cells its
  // radius can touch, and the caller's own exact distance check
  // still decides — the index narrows WHO is asked, never what
  // is true. It rebuilds lazily: when the company changes size,
  // when a death teleports a hero across the world, and once per
  // tick. A hero's walk between rebuilds is under a tile, which
  // the cell margins (radius rounded up to whole cells) absorb.
  const PCELL = 8;
  let pCells = null, pCellsSize = -1, pCellsDirty = true;
  const pCellKey = (cx, cy) => (cx + 64) * 8192 + (cy + 64);
  function pcells() {
    if (pCells && !pCellsDirty && pCellsSize === players.size) return pCells;
    const map = new Map();
    for (const p of players.values()) {
      const k = pCellKey(Math.floor(p.x / PCELL), Math.floor(p.y / PCELL));
      let a = map.get(k);
      if (!a) map.set(k, a = []);
      a.push(p);
    }
    pCells = map; pCellsSize = players.size; pCellsDirty = false;
    return map;
  }
  // Visit every hero whose CELL lies within r of (x, y) — a
  // superset of the heroes truly within r; the caller's exact
  // check decides. Return false from fn to stop early.
  function eachPlayerNear(x, y, r, fn) {
    const map = pcells();
    const cr = Math.ceil(r / PCELL);
    const cx = Math.floor(x / PCELL), cy = Math.floor(y / PCELL);
    for (let gy = cy - cr; gy <= cy + cr; gy++) for (let gx = cx - cr; gx <= cx + cr; gx++) {
      const a = map.get(pCellKey(gx, gy));
      if (!a) continue;
      for (const q of a) if (fn(q) === false) return;
    }
  }
  // Item 48, stage C: LIGHT POOLS. Heroes standing near one
  // another (within 4 tiles) pool their light: each nearby
  // hero widens your ring by 35%, capped at two friends
  // (+70%) — a pair's 5.5 becomes 7.4, a Star-Sight pair's 6.5
  // becomes 8.8. Safer together, never safe: the ring buys
  // sight and breathing room, and the Darkness keeps its
  // teeth — beasts still cross lit ground to bite. Memoized
  // briefly per hero; the stamp pass, the lit checks, and the
  // state feed all read the same pooled figure, and the
  // stamped-light window carries the pooled shape to the
  // client's own eyes, so what the map shows is what pools.
  function poolRingOf(p) {
    const now = Date.now();
    const base = ringOf(p);
    if (p._poolAt && now - p._poolAt < 500 && p._poolBase === base) return p._poolRing;
    let n = 0;
    // A direct scan, deliberately: the count is memoized for
    // half a second, so this runs twice a second per hero at
    // most — and a direct scan stays true however a hero came
    // to stand where they stand. (The tick's hot paths —
    // tickMonsters, isLitAt — use the spatial index instead;
    // they run inside the tick, where the index is fresh.)
    for (const q of players.values()) {
      if (q === p) continue;
      const dx = q.x - p.x, dy = q.y - p.y;
      if (dx * dx + dy * dy <= 16) n++;
    }
    p._poolRing = Math.round(base * (1 + 0.35 * Math.min(2, n)) * 10) / 10;
    p._poolBase = base;
    p._poolAt = now;
    return p._poolRing;
  }
  const stampLitAt = (x, y, now) => { const e = litUntil.get(LK(x, y)); return e !== undefined && e > now; };
  // The widest ring a hero can carry: Star-Sight's 6.5, pooled
  // to +70% and rounded — 11.2 covers every case with margin.
  const MAX_RING = 11.2;
  function isLitAt(x, y, now = Date.now()) {
    if (x < 0 || y < 0 || x >= world.w || y >= world.h) return false;
    if (permLit.has(LK(x, y))) return true;
    if (stampLitAt(x, y, now)) return true;
    // Only a hero whose ring could reach this tile can light it;
    // the index names those few, the same circle test decides.
    let lit = false;
    eachPlayerNear(x + 0.5, y + 0.5, MAX_RING, (p) => {
      const dx = x + 0.5 - p.x, dy = y + 0.5 - p.y, r = poolRingOf(p);
      if (dx * dx + dy * dy <= r * r) { lit = true; return false; }
    });
    return lit;
  }
  // Stamp light over every tile whose center falls within `radius`
  // of the float point (fx, fy), lasting until `expiry`.
  function stampLight(fx, fy, radius, expiry) {
    const r = Math.ceil(radius);
    for (let y = Math.floor(fy) - r; y <= Math.floor(fy) + r; y++)
      for (let x = Math.floor(fx) - r; x <= Math.floor(fx) + r; x++) {
        if (x < 0 || y < 0 || x >= world.w || y >= world.h) continue;
        const k = LK(x, y);
        if (permLit.has(k)) continue;
        const dx = x + 0.5 - fx, dy = y + 0.5 - fy;
        if (dx * dx + dy * dy > radius * radius) continue;
        if ((litUntil.get(k) || 0) < expiry) { litUntil.set(k, expiry); darkDirty = true; }
      }
  }
  const alphaPeaceful = (zone, now) => {
    const fell = zone && alphaPeace[zone.name];
    return fell !== undefined && now < fell + cfg.alphaPeaceMs;
  };
  const darkNeighbor = (x, y, now) => {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= world.w || ny >= world.h) return true;
      if (!permLit.has(LK(nx, ny)) && !stampLitAt(nx, ny, now)) return true;
    }
    return false;
  };

  // -- remembered country: per-hero seen bitsets, one per town region ------
  // A town's region is its territory's strip of the world: from its
  // own western edge to the next town's. Founding a new town never
  // moves an older region's columns, so a hero's memory of one town
  // is never scrambled by the world growing past it.
  function regionX0(i) { return world.towns[i].tox ?? (i === 0 ? 0 : world.towns[i].ox - TOWN_GAP); }
  function regionX1(i) { return i + 1 < world.towns.length ? regionX0(i + 1) : world.w; }
  function regionOf(x) {
    // The rebuilt array answers in O(1); the scan stays as the
    // fallback for any x the array does not cover.
    if (regionByX && x >= 0 && x < regionByX.length) return regionByX[x];
    for (let i = 0; i < world.towns.length; i++) {
      if (x >= regionX0(i) && x < regionX1(i)) return i;
    }
    return -1;
  }
  const seenByPlayer = new Map(); // playerId -> Map(townId -> Buffer)
  const seenDirty = new Set(); // playerIds whose memory needs saving
  function seenBuf(playerId, townIdx) {
    let per = seenByPlayer.get(playerId);
    if (!per) { per = new Map(); seenByPlayer.set(playerId, per); }
    const townId = world.towns[townIdx].id;
    let buf = per.get(townId);
    const need = Math.ceil((regionX1(townIdx) - regionX0(townIdx)) * world.h / 8);
    if (!buf || buf.length < need) {
      const grown = Buffer.alloc(need);
      if (buf) buf.copy(grown);
      buf = grown;
      per.set(townId, buf);
    }
    return buf;
  }
  function loadSeen(playerId) {
    if (seenByPlayer.has(playerId)) return;
    const per = new Map();
    seenByPlayer.set(playerId, per);
    for (const row of store.seenOf(playerId)) per.set(row.town_id, Buffer.from(row.bits));
  }
  function markSeen(playerId, x, y) {
    const i = regionOf(x);
    if (i < 0) return;
    const buf = seenBuf(playerId, i);
    const idx = y * (regionX1(i) - regionX0(i)) + (x - regionX0(i));
    const byte = idx >> 3, bit = 1 << (idx & 7);
    if (!(buf[byte] & bit)) { buf[byte] |= bit; seenDirty.add(playerId); }
  }
  function seenHas(playerId, x, y) {
    const i = regionOf(x);
    if (i < 0) return false;
    const buf = seenBuf(playerId, i);
    const idx = y * (regionX1(i) - regionX0(i)) + (x - regionX0(i));
    return !!((buf[idx >> 3] >> (idx & 7)) & 1);
  }
  function saveSeen(playerId) {
    const per = seenByPlayer.get(playerId);
    if (!per) return;
    for (const [townId, buf] of per) store.setSeen(playerId, townId, buf);
    seenDirty.delete(playerId);
  }
  function flushSeen() { for (const pid of [...seenDirty]) saveSeen(pid); }
  // What the welcome hands a returning hero: their whole memory,
  // base64, keyed by town — the client shades its map from this.
  function seenWire(playerId) {
    loadSeen(playerId);
    const out = {};
    for (let i = 0; i < world.towns.length; i++) {
      out[world.towns[i].id] = seenBuf(playerId, i).toString('base64');
    }
    return out;
  }
  const townWire = () => world.towns.map((t) => [t.cx, t.cy]);
  const regionWire = () => world.towns.map((t, i) => [regionX0(i), regionX1(i) - regionX0(i)]);

  // The darkness breathes: heroes stamp the ground they stand on and
  // remember what they see lit; monsters pull the dark back over the
  // tiles they haunt; lair country drinks light fastest; and every
  // lit edge is eaten slowly by the dark beyond it. Nothing here ever
  // harms a soul — the Darkness governs sight, not strength.
  function darkTick(now) {
    // Tended wild plantings hold their light: a lamp in the wild
    // country, kept while its drink lasts. The stamps are renewed
    // each dark tick; when the drink runs out they are simply not
    // renewed, the dark takes the ground back at its own pace, and
    // the plant sleeps — unharmed, and ready to wake at a watering.
    for (const pl of store.allPlantings()) {
      if (pl.plot_id >= 0) continue;
      if ((pl.water_until || 0) > now) stampLight(pl.x + 0.5, pl.y + 0.5, PLANT_LIGHT_R, now + 45_000);
    }
    // A fallen bundle holds its light while it waits — a small lamp
    // on dark country, marking where a hero fell until its owner
    // comes back for what they carried. Renewed each tick, like a
    // tended plant.
    for (const b of store.allBundles()) {
      stampLight(b.x + 0.5, b.y + 0.5, PLANT_LIGHT_R, now + 45_000);
    }
    for (const p of players.values()) {
      stampLight(p.x, p.y, poolRingOf(p), now + cfg.presenceLightMs);
      const hx = Math.floor(p.x), hy = Math.floor(p.y);
      for (let y = hy - 12; y <= hy + 12; y++)
        for (let x = hx - 12; x <= hx + 12; x++) {
          if (x < 0 || y < 0 || x >= world.w || y >= world.h) continue;
          if (isLitAt(x, y, now)) markSeen(p.id, x, y);
        }
    }
    for (const m of monsters) {
      if (m.deadUntil > now) continue;
      const mx = Math.floor(m.x), my = Math.floor(m.y);
      // Peace belongs to the country, not the beast: any monster
      // standing in a fallen alpha's zone leaves its light alone,
      // and country inside a zone is drunk faster by whatever
      // stands in it.
      const mz = zoneAt(mx, my) || m.zone;
      if (alphaPeaceful(mz, now)) continue;
      const eat = (mz ? 2 : 1) * ERODE_PER_TICK;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const k = LK(mx + dx, my + dy);
        const e = litUntil.get(k);
        if (e === undefined) continue;
        if (e - eat <= now) litUntil.delete(k); else litUntil.set(k, e - eat);
        darkDirty = true;
      }
    }
    for (const [k, e0] of [...litUntil]) {
      if (e0 <= now) { litUntil.delete(k); darkDirty = true; continue; }
      const x = k % 8192, y = Math.floor(k / 8192);
      const z = zoneAt(x, y);
      if (z) {
        if (alphaPeaceful(z, now)) continue; // a fallen alpha's country rests
        if (e0 - WELL_PER_TICK <= now) litUntil.delete(k); else litUntil.set(k, e0 - WELL_PER_TICK);
        darkDirty = true;
      } else if (darkNeighbor(x, y, now)) {
        if (e0 - CREEP_PER_TICK <= now) litUntil.delete(k); else litUntil.set(k, e0 - CREEP_PER_TICK);
        darkDirty = true;
      }
    }
  }

  // The nearest ready forage source within its gather range, if any.
  // Gather ranges are a couple of tiles, so the hero's own spatial
  // cell and its neighbours hold every candidate (item 42).
  function forageNodeNear(p, now) {
    let best = null, bd = Infinity;
    const cx = Math.floor(p.x / 24), cy = Math.floor(p.y / 24);
    for (let gy = cy - 1; gy <= cy + 1; gy++) for (let gx = cx - 1; gx <= cx + 1; gx++) {
      const cell = forageCells.get(CELL24(gx, gy));
      if (!cell) continue;
      for (const n of cell) {
        if (!forageReadyFor(p, n.x, n.y, now)) continue;
        const d = distToTile(p, n.x, n.y);
        if (d <= FORAGE[n.type].range && d < bd) { bd = d; best = n; }
      }
    }
    return best;
  }

  // Growth under the garden law: a planting gathers growth only
  // while it has water. growth_ms is what it had gathered when last
  // settled (at anchor_at); since then it has grown for exactly the
  // time its drink lasted. A dry plant simply waits — its growth
  // pauses; it never wilts, never dies, is never punished — and
  // watering settles the account and pours again. Stage: 0 seed,
  // 1 sprout, 2 grown.
  function effGrowthOf(planting, now) {
    let g = planting.growth_ms || 0;
    const anchor = planting.anchor_at || planting.planted_at || now;
    const wet = Math.min(now, planting.water_until || 0);
    if (wet > anchor) g += wet - anchor;
    return Math.min(g, 2 * cfg.growMs);
  }
  function stageOf(planting, now) {
    return Math.max(0, Math.min(2, Math.floor(effGrowthOf(planting, now) / cfg.growMs)));
  }
  const isWatered = (planting, now) => (planting.water_until || 0) > now;
  // Thirsty enough to accept a drink: less than half a deep drink left.
  const isThirsty = (planting, now) => (planting.water_until || 0) - now < cfg.waterSpanMs / 2;
  // Settle a planting's gathered growth at `now` (the drink's clock
  // keeps its own time in water_until; settling only banks growth).
  function settlePlanting(planting, now) {
    const g = effGrowthOf(planting, now);
    store.settlePlanting(planting.id, g, now);
    planting.growth_ms = g;
    planting.anchor_at = now;
    return planting;
  }

  const players = new Map(); // playerId -> runtime player
  const monsters = [];
  const gate = { bothSince: 0, openUntil: 0, stones: [0, 0] };
  const pending = new Map(); // ceremony session id -> {kind, credId?, challenge, exp}
  const tickets = new Map(); // ticket -> {playerId, exp}
  const pulses = new Map(); // playerId -> {challenge, deadline}
  const authorTokens = new Map(); // token -> {credId, exp}

  // passable(x, y, isMonster, now): the gate tile opens only for
  // players, and only while the fellowship gate stands open. World
  // objects (chests, notables) stand in the way wherever they stand.
  const passable = (x, y, isMonster, now) => {
    if (objSolidAt(x, y)) return false;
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
    if (objSolidAt(tx, ty)) return true;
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

  function spawnPoint(center = VILLAGE) {
    for (let r = 0; r < 8; r++)
      for (let y = center.y - r; y <= center.y + r; y++)
        for (let x = center.x - r; x <= center.x + r; x++)
          if (FLOOR.has(tileAt(x, y)) && !objSolidAt(x, y)) return { x, y };
    return { ...center };
  }

  // Every town is a spawn-safe zone: nothing hostile appears within
  // reach of any green, nor on a homestead or its apron. The wilds
  // between towns are well stocked — outside the towns is not a safe
  // place, and was never meant to be.
  const nearPlot = (x, y) => world.plots.some((pl) =>
    x >= pl.x - 1 && x < pl.x + PLOT_W + 1 && y >= pl.y - 1 && y < pl.y + PLOT_H + 1);
  const townCheb = (x, y) => Math.min(...world.towns.map((t) => Math.max(Math.abs(x - t.cx), Math.abs(y - t.cy))));
  let trollFlip = 0;
  // Daniel's law (Dec 31, 2026): no bad guys in town. A belted
  // town's canvas holds no monster spawn points at all, and its
  // Commons stays uncamped too — lairs lair in the Marches,
  // wanderers wander the Wilds and the Marches. (The Vale keeps its
  // older shape: its zones were founded inside its one grid, before
  // the measuring.) The movement side of the law — the bar at the
  // border, in moveMonsterAxis — completes it: nothing generated
  // here may start on town ground, and nothing living may cross
  // onto it either.
  function townCampFree(x, y) {
    for (const t of world.towns) {
      if (!(t.tw > t.w)) continue; // belted towns only
      if (x >= t.ox && x < t.ox + t.w && y >= t.oy && y < t.oy + t.h) return false;
      const d = bandDistToCanvas(t, x, y);
      if (d >= 1 && d <= COMMONS_D) return false;
    }
    return true;
  }

  function monsterSpawnPos(kindIdx, zone = null) {
    for (let tries = 0; tries < 500; tries++) {
      let x, y;
      if (zone) {
        x = zone.x0 + Math.floor(Math.random() * (zone.x1 - zone.x0 + 1));
        y = zone.y0 + Math.floor(Math.random() * (zone.y1 - zone.y0 + 1));
      } else if (kindIdx === 3) { const h = [[NOOK.x0 + 3, NOOK.y0 + 3], [NOOK.x1 - 3, NOOK.y1 - 3]][trollFlip++ % 2]; x = h[0]; y = h[1]; } // the trolls keep to their nook
      else {
        x = 2 + Math.floor(Math.random() * (world.w - 4));
        y = 2 + Math.floor(Math.random() * (world.h - 4));
      }
      const t = tileAt(x, y);
      if (!FLOOR.has(t)) continue;
      if (t === 'd' || t === '=') continue; // roads are traveled country — never camped, never spawned on
      if (isTownGround(x, y)) continue; // no bad guys in town: nothing hostile appears on town ground
      if (plotIdAt(x, y) >= 0 || nearPlot(x, y)) continue; // homesteads stay safe
      if (!townCampFree(x, y)) continue; // no bad guys in town: not the canvas, not the Commons
      if (kindIdx !== 3 && inNook(x, y)) continue;
      const d = townCheb(x, y);
      if (zone) { if (d < 7) continue; } // even named country keeps off the greens
      else {
        if (kindIdx === 2 && (t !== 'f' || d < 8)) continue; // spiders haunt the forest floors, clear of the towns
        if (kindIdx === 1 && d < 13) continue;               // wolves keep to the outer wilds
        if (kindIdx === 0 && d < 9) continue;                // goblins keep off every town's doorstep
      }
      return { x, y };
    }
    return null;
  }
  // An alpha holds its lair: its home is hard by the lair stone.
  function alphaSpawnPos(zone) {
    for (let tries = 0; tries < 500; tries++) {
      const x = zone.x0 + Math.floor(Math.random() * (zone.x1 - zone.x0 + 1));
      const y = zone.y0 + Math.floor(Math.random() * (zone.y1 - zone.y0 + 1));
      if (Math.hypot(x - zone.lair.x, y - zone.lair.y) > 3.5) continue;
      const t = tileAt(x, y);
      if (!FLOOR.has(t) || t === 'd' || t === '=') continue;
      if (isTownGround(x, y)) continue; // no bad guys in town, alphas included
      if (plotIdAt(x, y) >= 0 || nearPlot(x, y)) continue;
      if (zone.alphaKind !== 3 && inNook(x, y)) continue;
      return { x, y };
    }
    return monsterSpawnPos(zone.alphaKind, zone);
  }

  function spawnMonster(kindIdx, zone = null, alphaName = null) {
    const spec = MONSTER_KINDS[kindIdx];
    const pos = alphaName ? alphaSpawnPos(zone) : monsterSpawnPos(kindIdx, zone);
    if (!pos) return null;
    const m = {
      kind: kindIdx, x: pos.x + 0.5, y: pos.y + 0.5, hp: 1, maxHp: 1,
      moveCdUntil: 0, biteCdUntil: 0, deadUntil: 0, dazedUntil: 0, home: pos,
      fx: 0, fy: 1, wdx: 0, wdy: 0, wanderUntil: 0,
      zone: zone || null, alpha: alphaName || null, hitters: new Set(),
      // A face of its own, fixed for the life of this body: goblins
      // come spearman, brute, and sneak; wolves grey, black, and
      // scarred; spiders brown, black, and red-marked; trolls mossy
      // and rocky. Alphas wear the last and grandest of their kind.
      variant: alphaName ? (kindIdx === 3 ? 1 : 2) : (kindIdx === 3 ? (Math.random() < 0.5 ? 0 : 1) : (Math.random() * 3) | 0),
    };
    applyBandScale(m, spec, pos.x, pos.y);
    m.hp = m.maxHp;
    monsters.push(m);
    return m;
  }
  // Named country keeps its own numbers: each zone's spawn table is
  // topped up at boot and whenever the world grows, and each lair
  // holds exactly one alpha.
  // The company rule (item 14): a zone's table is its BASE count for
  // a lone hero; each extra hero standing in the zone raises the
  // target by half again (rounded up), never past double. When the
  // company leaves, nothing is struck from the country — the extra
  // beasts simply are not replaced as they fall, and the zone
  // settles back to its base on its own.
  function zoneTarget(z, base) {
    const h = heroesInZone(z);
    if (h <= 1) return base;
    return Math.min(Math.ceil(base * (1 + 0.5 * (h - 1))), base * 2);
  }
  function ensureZoneMonsters() {
    for (const z of zones) {
      for (const [k, count] of Object.entries(z.spawns)) {
        const kindIdx = Number(k);
        const target = zoneTarget(z, count);
        // A lone hero's zone is exactly as it ever was: fallen
        // bodies count toward the table and return on their own
        // clocks — nothing extra rises. A BUSY zone (company raised
        // the target) tops up its LIVING toward the target, so the
        // country stays populated while the company hunts; bodies
        // (living + returning) never exceed target + one base table.
        let living = 0, total = 0;
        const nowMs = Date.now();
        for (const m of monsters) if (m.zone === z && m.kind === kindIdx && !m.alpha) { total++; if (m.deadUntil <= nowMs) living++; }
        if (target > count) {
          while (living < target && total < target + count) { if (!spawnMonster(kindIdx, z)) break; living++; total++; }
        } else {
          while (total < target) { if (!spawnMonster(kindIdx, z)) break; total++; }
        }
      }
      if (!monsters.some((m) => m.alpha && m.zone === z)) spawnMonster(z.alphaKind, z, z.alphaName);
    }
  }
  MONSTER_KINDS.forEach((spec, i) => { for (let n = 0; n < spec.count; n++) spawnMonster(i); });
  // A world of more towns has more wilds, and the wilds keep their
  // Phase A densities: each town beyond the first stocks its region.
  function topUpMonsters() {
    const extra = Math.max(0, world.towns.length - 1);
    const bonus = [32 * extra, 20 * extra, 18 * extra, 0]; // item 38: the same proportion of the raised counts
    MONSTER_KINDS.forEach((spec, i) => {
      let have = monsters.reduce((n, m) => n + (m.kind === i ? 1 : 0), 0);
      while (have < spec.count + bonus[i]) {
        const before = monsters.length;
        spawnMonster(i);
        if (monsters.length === before) break;
        have++;
      }
    });
  }
  topUpMonsters();
  ensureZoneMonsters();

  // -- standing / persistence helpers --------------------------------------
  function persist(p) {
    store.setCharacter(p.id, {
      level: p.level, xp: p.xp, renown: p.renown,
      boons: p.boons, pending: p.pending, overflow: p.overflow || 0,
    });
  }
  // Standing flows in, and levels follow — but a level does not
  // land until its boon is chosen: it waits in the panel, at every
  // rung of the ladder (2 through MAX_LEVEL). If three choices
  // already wait, standing simply banks. And at the ladder's top
  // the shape changes for good: the hero is an elder, levels and
  // health stop climbing, and standing earned beyond the top
  // accrues as OVERFLOW — kept in the pack, poured into a town's
  // Tending at its chest. Renown keeps counting either way:
  // standing, never power.
  function awardStanding(p, n, now, place = false) {
    if (place && p.fx && p.fx.placexp) n = Math.round(n * (1 + p.fx.placexp));
    if (n <= 0) { persist(p); return; }
    p.renown += n;
    if (p.level >= MAX_LEVEL && p.pending === 0) {
      p.overflow = (p.overflow || 0) + n;
      persist(p);
      return;
    }
    p.xp += n;
    let guard = 0;
    while (guard++ < 24) {
      const effLevel = p.level + p.pending;
      if (p.xp < needFor(effLevel)) break;
      if (effLevel + 1 <= MAX_LEVEL) {
        if (p.pending >= 3) break; // three choices already wait — the Vale is patient
        p.xp -= needFor(effLevel);
        p.pending += 1;
      } else if (p.pending === 0) {
        p.xp -= needFor(effLevel);
        p.level += 1;
        p.hp = maxHp(p); // level-up fully heals
      } else break;
    }
    persist(p);
  }
  const sendNote = (p, text) => { if (p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'note', text })); };
  // Item 48, stage C: care traces, delivered — the words a
  // neighbor's watering left for the garden's keeper, spoken
  // on entering and whenever the garden sheet opens, once each.
  function sendCareNotes(p) {
    const rows = store.unshownCareNotes(p.id);
    if (!rows.length) return;
    for (const r of rows) sendNote(p, `${r.tenderName} watered your ${r.label} while you were away.`);
    store.markCareNotesShown(rows.map((r) => r.id), Date.now());
  }

  // -- boons, and the pack ------------------------------------------------------
  // What the panel offers a hero whose level-up waits: one of two
  // boons from their class, at levels 2, 3, and 4.
  function pendingOffer(p) {
    if (p.pending <= 0) return null;
    const pairs = (BOONS[p.cls] || [])[p.level - 1];
    if (!pairs) return null;
    // Item 69: an emptied rung is offered as what it is — a
    // level with no boon on it — never papered over.
    if (pairs.length === 0) return { lv: p.level + 1, opts: [], bare: true };
    return { lv: p.level + 1, opts: pairs.map((b) => [b.name, b.desc, b.id, specOfBoon(b)]) };
  }
  function chooseBoon(p, idx) {
    if (p.pending <= 0) return;
    const pairs = (BOONS[p.cls] || [])[p.level - 1];
    const boon = pairs && pairs[idx];
    if (!boon) {
      // The bare rung (item 69): no boon waits here — the level
      // still lands, whole and healing, and the note says why.
      if (pairs && pairs.length === 0) {
        p.level += 1;
        p.pending -= 1;
        p.hp = maxHp(p);
        persist(p);
        sendNote(p, `Level ${p.level}. This rung grants no boon — the boons it once offered did nothing, and they have been removed. The level is yours all the same.`);
      }
      return;
    }
    p.boons.push(boon.id);
    p.fx = fxOf(p);
    p.level += 1;
    p.pending -= 1;
    p.hp = maxHp(p); // the choosing completes the level — and heals, as level-ups do
    persist(p);
    sendNote(p, `Level ${p.level}. You take the boon: ${boon.name} — ${boon.desc} ${specOfBoon(boon)}`);
  }

  // The pack, as the panel shows it: every gear thing the hero owns
  // (equipped marked), and the stackables counted.
  function sendInv(p) {
    if (p.ws.readyState !== 1) return;
    const gear = store.gearOf(p.id).map((g) => {
      const isW = !!WEAPON_BY_ID[g.def];
      const def = isW ? WEAPON_BY_ID[g.def] : ARMOR_BY_ID[g.def];
      const eq = p.wItem && g.id === p.wItem.id ? 'w' : p.aItem && g.id === p.aItem.id ? 'a' : '';
      return [g.id, isW ? 0 : 1, def ? def.idx : -1, eq];
    });
    p.ws.send(JSON.stringify({
      t: 'inv', gear, ov: p.overflow || 0,
      stack: {
        sapling: p.seeds.sapling, garden: p.seeds.garden, flowers: p.seeds.flowers, arrow: p.arrows, acorn: p.pouch,
        berries: store.stackCount(p.id, 'berries'), blooms: store.stackCount(p.id, 'blooms'),
        herbs: store.stackCount(p.id, 'herbs'), honeycomb: store.stackCount(p.id, 'honeycomb'),
      },
      cuts: store.stacksLike(p.id, 'cut:').map((r) => ({ key: r.item, name: cutNameOf(r.item), n: r.qty, from: r.gift_from || null })),
    }));
  }

  // Eating: the field's own healing (Daniel's ruling, Dec 31,
  // 2026). Produce is food — berries mend a little, honeycomb
  // more, an herb bundle most: the healer's gift, as its flavor
  // always promised. Server-authoritative, one bite at a time on
  // the shared action cooldown so it cannot be spammed mid-swing,
  // anywhere at all (that is the point), and refused kindly at
  // full health so nothing is ever eaten for nothing. Nothing new
  // is stored — the same inventory rows, one fewer.
  const EAT_HEAL = { berries: 4, honeycomb: 8, herbs: 12 };
  const EAT_LINE = {
    berries: 'You eat the berries, tart and bright, and feel strength return.',
    honeycomb: 'You eat the honeycomb, slow gold, and the ache eases.',
    herbs: 'You eat the herb bundle, bitter and kind, and your hurts close a little.',
  };
  function eatItem(p, item, now) {
    const heal = EAT_HEAL[item];
    if (!heal) return;
    if (now < p.actCdUntil) return;
    p.actCdUntil = now + 250;
    if (p.hp >= maxHp(p)) return sendNote(p, 'You are hale and whole — save it for a road that has bitten you.');
    if (!store.takeStack(p.id, item, 1)) return sendNote(p, 'There is none in your pack.');
    p.hp = Math.min(maxHp(p), p.hp + heal);
    sendNote(p, `${EAT_LINE[item]} (+${heal} health)`);
    sendInv(p);
  }

  // Throwing away (Daniel, Jan 1, 2027): a piece of GEAR can be
  // discarded from the pack — destroyed, gone for good, NOT
  // dropped on the ground (no bundle, no spill, nothing left
  // behind). The client's two-tap arm makes the permanence
  // plain before the deed is ever sent; the server is the
  // authority all the same. The scope, as Daniel settled it the
  // same day, is gear ONLY — staffs and stuff. Everything else
  // in the pack is protected: the consumable foods (what the
  // pack offers Eat on), golden acorns and ordinary acorns,
  // seeds, cuttings, cut blooms, and arrows are eaten, planted,
  // shot, or given — never thrown away — and a forged toss
  // aimed at any of them is refused plainly, the thing intact.
  // Nothing is logged and nothing new is stored — a row is
  // removed, and the pack refreshes with the deed.
  function tossItem(p, item, now) {
    if (typeof item === 'string' && item.startsWith('gear:')) {
      return tossGear(p, Number(item.slice(5)), now);
    }
    if (EAT_HEAL[item]) {
      return sendNote(p, 'Food is never thrown away in the Vale — eat it, or leave it at the town chest for whoever is hungry.');
    }
    return sendNote(p, 'That is not thrown away — only gear is thrown away.');
  }

  // Throwing away a piece of gear (Daniel, Jan 1, 2027): one
  // named thing, destroyed whole — the row itself deleted, as a
  // stack's row is. A piece in hand or worn leaves the hand
  // first, by the chest's own pattern (chestGiveGear clears the
  // grip before the piece leaves the pack): the hero is never
  // left holding a ghost. An exclusive's end is spoken with its
  // weight — it was the calling's own treasure — but the law is
  // the same: destruction is not a transfer, so nothing here
  // bends the chest's gift rule.
  function tossGear(p, id, now) {
    const g = store.getGear(id);
    if (!g || g.owner_id !== p.id) {
      return sendNote(p, 'That piece is not in your pack to throw away.');
    }
    if (now < p.actCdUntil) return;
    p.actCdUntil = now + 250;
    const isW = !!WEAPON_BY_ID[g.def];
    const def = isW ? WEAPON_BY_ID[g.def] : ARMOR_BY_ID[g.def];
    if (!def) return;
    if (p.wItem && p.wItem.id === g.id) { p.wItem = null; p.wDef = FISTS; store.setEquipped(p.id, 'weapon', null); }
    if (p.aItem && p.aItem.id === g.id) { p.aItem = null; p.aDef = NO_ARMOR; store.setEquipped(p.id, 'armor', null); }
    store.removeGear(g.id);
    const nm = def.name.startsWith('The ') ? def.name : `the ${def.name}`;
    sendNote(p, def.only
      ? `You throw away ${nm} — your calling’s own treasure, gone for good.`
      : `You throw away ${nm} — gone for good.`);
    sendInv(p);
  }

  // Equip or put away a piece of gear. Universal gear never refuses
  // a hand — the heft law decides how well it serves (effAtk/effDef),
  // and the pack shows the effective number. Only the EXCLUSIVES
  // keep a mark: another class may not bear them at all, and the
  // refusal states the law. Taking a thing was always lawful.
  function equipItem(p, id) {
    const g = store.getGear(Number(id));
    if (!g || g.owner_id !== p.id) return;
    const isW = !!WEAPON_BY_ID[g.def];
    const def = isW ? WEAPON_BY_ID[g.def] : ARMOR_BY_ID[g.def];
    if (!def) return;
    const cur = isW ? p.wItem : p.aItem;
    if (cur && cur.id === g.id) {
      store.setEquipped(p.id, isW ? 'weapon' : 'armor', null);
      if (isW) { p.wItem = null; p.wDef = FISTS; } else { p.aItem = null; p.aDef = NO_ARMOR; }
      sendNote(p, `You put away the ${def.name}.`);
    } else {
      if (!mayBear(def, p.cls)) {
        return sendNote(p, `A ${CLASS_FULL[p.cls]} may not ${isW ? 'bear' : 'wear'} the ${def.name}. The law: ${lawOf(def)}.`);
      }
      store.setEquipped(p.id, isW ? 'weapon' : 'armor', g.id);
      if (isW) { p.wItem = g; p.wDef = def; } else { p.aItem = g; p.aDef = def; }
      sendNote(p, isW ? `You take up the ${def.name}.` : `You wear the ${def.name} now.`);
    }
    sendInv(p);
  }

  // -- founding a town -------------------------------------------------------
  // Daniel's ruling: when a newcomer arrives and finds no unclaimed
  // plot in ANY town, a new town is generated at that moment — and
  // because generation here is synchronous and single-threaded, the
  // check-and-generate can never interleave with another arrival:
  // two newcomers at the same instant found exactly one town.
  function maybeFoundTown(newcomerId) {
    if (store.allHomesteads().length < world.plots.length) return null;
    return foundTown(newcomerId);
  }

  function foundTown(newcomerId) {
    const id = world.towns.length + 1;
    const nameIdx = id - 2;
    const name = nameIdx < TOWN_NAMES.length
      ? TOWN_NAMES[nameIdx]
      : 'New ' + TOWN_NAMES[nameIdx % TOWN_NAMES.length];
    const seed = crypto.randomInt(1, 2 ** 30);
    const rng = mulberry32(seed);
    const character = TOWN_CHARACTERS[Math.floor(rng() * TOWN_CHARACTERS.length)];
    // The whole country as ONE cloth: the territory (canvas + its
    // 44-tile belt) is generated entire, then appended east of
    // everything that stands. The world also grows south the first
    // time, to the territory's full height; south of the elder
    // country is the world's rim rock. What already stands is
    // copied tile for tile — a founding never re-rolls the elder
    // country, the Vale least of all.
    const terr = generateTerritory(rng, character);
    const tox = world.w, toy = 0;
    const ox = tox + BELT, oy = toy + BELT;
    const newW = tox + TERR_W;
    const newH = Math.max(world.h, TERR_H);
    const grid = [];
    for (let y = 0; y < newH; y++) {
      const row = [];
      for (let x = 0; x < newW; x++) {
        if (x < world.w && y < world.h) row.push(terrain.grid[y][x]);
        else if (x >= tox && y >= toy && y < toy + TERR_H) row.push(terr.grid[y - toy][x - tox]);
        else row.push('H');
      }
      grid.push(row);
    }
    const prev = world.towns[world.towns.length - 1];
    carveRoad(grid, newW, newH, { x: prev.road_x, y: prev.road_y }, { x: ox, y: toy + terr.streetY });
    const town = {
      id, name, cx: tox + terr.green.x, cy: toy + terr.green.y, ox, oy, w: TOWN_W, h: TOWN_H,
      character, seed, chest_x: tox + terr.chest.x, chest_y: toy + terr.chest.y,
      board_x: tox + terr.board.x, board_y: toy + terr.board.y, road_x: ox + TOWN_W - 1, road_y: toy + terr.streetY,
      created_at: Date.now(), created_for: newcomerId ?? null,
      tox, toy, tw: TERR_W, th: TERR_H,
    };
    const newPlots = terr.plots.map((pl, j) => ({ plot_id: (id - 1) * 24 + j, town_id: id, x: tox + pl.x, y: toy + pl.y }));
    // Notables of the new lands: one or two, and they keep to the
    // Commons — the near country, a real walk from the green but
    // never out in the marches. Never on a road or a plot.
    const notables = [];
    const wantNotables = 1 + (rng() < 0.6 ? 1 : 0);
    const usedNames = new Set(world.notables.map((n) => n.name));
    for (let tries = 0; tries < 900 && notables.length < wantNotables; tries++) {
      const x = tox + 2 + Math.floor(rng() * (TERR_W - 4));
      const y = toy + 2 + Math.floor(rng() * (TERR_H - 4));
      const d = bandDistToCanvas(town, x, y);
      if (d < 2 || d > COMMONS_D) continue;
      const t = grid[y][x];
      if (!FLOOR.has(t) || t === 'd') continue;
      if (Math.max(Math.abs(x - town.cx), Math.abs(y - town.cy)) < 7) continue;
      if (notables.some((n) => Math.abs(n.x - x) + Math.abs(n.y - y) < 10)) continue;
      const def = NOTABLE_DEFS.find((d2) => !usedNames.has(d2.name)) || NOTABLE_DEFS[Math.floor(rng() * NOTABLE_DEFS.length)];
      usedNames.add(def.name);
      notables.push({ town_id: id, kind: def.kind, name: def.name, x, y });
    }
    store.transaction(() => {
      terrain.grid = grid;
      world.w = newW;
      world.h = newH;
      rebuildTerrainStr();
      persistWorld();
      store.addTown(town);
      for (const pl of newPlots) store.addPlot(pl.plot_id, pl.town_id, pl.x, pl.y);
      for (const nb of notables) store.addNotable(nb.town_id, nb.kind, nb.name, nb.x, nb.y);
    });
    world.towns = store.allTowns();
    world.plots = store.allPlots();
    world.notables = store.allNotables();
    // Named country rolls with the new lands: two zones, and they
    // lair in the Marches — the outer band of the new town's own
    // country, an expedition from its green. A zone's whole rect
    // must lie beyond the Wilds: the measure is the rect's nearest
    // approach to the canvas, and every tile of it is at least that
    // far out. Each zone keeps its lair and its alpha, persisted
    // like everything generated.
    {
      const usedNames = new Set(zones.map((z) => z.name));
      const templates = TOWN_ZONE_TEMPLATES.filter((tp) => !usedNames.has(tp.name));
      // The Marches ring runs from the Wilds' edge to the rim, so a
      // zone hugs one outer edge of the territory: its depth into
      // the ring is at most ~11, its length along the edge as long
      // as the country allows. Every tile of the rect then stands
      // beyond the Wilds — in the Marches proper.
      const sideRect = () => {
        const side = Math.floor(rng() * 4); // 0 E, 1 W, 2 S, 3 N
        const deep = 9 + Math.floor(rng() * 3);  // 9..11 into the ring
        const along = 12 + Math.floor(rng() * 7); // 12..18 along the edge
        if (side === 0 || side === 1) {
          const x0 = side === 0
            ? tox + TERR_W - 3 - deep
            : tox + 2;
          const y0 = toy + 2 + Math.floor(rng() * Math.max(1, TERR_H - along - 5));
          return { x0, y0, x1: x0 + deep, y1: y0 + along };
        }
        const y0 = side === 2
          ? toy + TERR_H - 3 - deep
          : toy + 2;
        const x0 = tox + 2 + Math.floor(rng() * Math.max(1, TERR_W - along - 5));
        return { x0, y0, x1: x0 + along, y1: y0 + deep };
      };
      for (let zi = 0; zi < 2 && templates.length; zi++) {
        const tp = templates.splice(Math.floor(rng() * templates.length), 1)[0];
        let rect = null;
        for (let tries = 0; tries < 160 && !rect; tries++) {
          const cand = sideRect();
          if (zones.some((z) => cand.x0 <= z.x1 + 2 && cand.x1 >= z.x0 - 2 && cand.y0 <= z.y1 + 2 && cand.y1 >= z.y0 - 2)) continue;
          rect = cand;
        }
        if (!rect) continue;
        const z = {
          name: tp.name, ...rect, spawns: tp.spawns,
          lair: { x: Math.floor((rect.x0 + rect.x1) / 2), y: Math.floor((rect.y0 + rect.y1) / 2) },
          alphaKind: tp.alphaKind, alphaName: tp.alphaName,
        };
        z.lair = resolveLair(z);
        zones.push(z);
      }
      persistZones();
    }
    rebuildObjects();
    rebuildDerived();
    rebuildPermLight();
    rebuildTownGround();
    topUpMonsters();
    ensureZoneMonsters();
    // Everyone online hears of it, and their maps grow with the world.
    const mapMsg = JSON.stringify({
      t: 'map', map: terrain.str, mw: world.w, mh: world.h,
      pl: world.plots.map((pl) => [pl.x, pl.y]), obj: objList,
      tw: townWire(), rg: regionWire(),
    });
    for (const q of players.values()) {
      if (q.ws.readyState !== 1) continue;
      q.ws.send(mapMsg);
      sendNote(q, `A new town has been founded: ${name}. The road east runs to it now.`);
    }
    return world.towns[world.towns.length - 1];
  }

  // -- HTTP layer -----------------------------------------------------------
  const app = express();

  // Stripe's webhook: the one door money knocks on. It is registered
  // BEFORE the JSON parser because signature verification needs the
  // raw body, byte for byte. Unconfigured (no client, no secret) it
  // fails closed with a 503 and a log line — never a crash, never a
  // silent accept. A completed checkout whose metadata names a
  // payment_requested notice marks it paid and puts it on the board;
  // duplicate deliveries are no-ops, because webhooks repeat.
  app.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), (req, res) => {
    if (!stripe || !cfg.stripeWebhookSecret) {
      console.log('[stripe] webhook called, but Stripe is not configured here — refused.');
      return res.status(503).json({ error: 'Stripe webhook is not configured.' });
    }
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], cfg.stripeWebhookSecret);
    } catch {
      console.log('[stripe] webhook signature check failed — refused.');
      return res.status(400).json({ error: 'Signature verification failed.' });
    }
    if (event.type === 'checkout.session.completed') {
      const obj = event.data.object || {};
      const ad = store.getAd(Number(obj.metadata?.ad_id));
      if (ad && ad.status === 'payment_requested' && (!ad.stripe_session || ad.stripe_session === obj.id)) {
        store.adPaid(ad.id, Date.now());
        ensureStatsToken(store.getAd(ad.id));
        console.log(`[stripe] notice ${ad.id} is paid (session ${obj.id}) — it is on the board for good.`);
      }
    } else if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
      // Money trouble is the author's to judge — log it, unpost nothing.
      console.log(`[stripe] ${event.type} — noted for the author; nothing is unposted automatically.`);
    }
    res.json({ received: true });
  });

  app.use(express.json({ limit: '64kb' }));
  const publicDir = path.join(__dirname, 'public');

  const cleanName = (v) => String(v ?? '').replace(/[<>&"']/g, '').trim().slice(0, 24);

  // Item 47 (Daniel, Jan 1, 2027): the name fence. A hero's name
  // is the game's ONLY free text, so it is kept clean at the gate:
  // profanity, slurs, and blasphemy are refused with kind words,
  // never an error code. The matching is wise to leetspeak and
  // spacing tricks (the name is folded — leet letters unbent,
  // "ph" read as "f", camel humps and digit runs split into
  // words, spaces squeezed out for a second look) but it judges
  // WHOLE WORDS only, so an innocent name that merely contains a
  // hard string inside a longer word — Cassandra, Dickens,
  // Scunthorpe, Godfrey — passes untouched. What slips past the
  // fence is the flag's business: any hero can flag a name for
  // the author, who alone can rename (see /author).
  const NAME_LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i', '|': 'l' };
  const NAME_BANNED = new Set([
    'fuck', 'fucking', 'fucker', 'motherfucker', 'shit', 'shitty', 'bitch', 'bitches',
    'bastard', 'asshole', 'assholes', 'dick', 'cock', 'pussy', 'whore', 'slut', 'cunt',
    'goddamn', 'goddam', 'nigger', 'nigga', 'faggot', 'fag', 'retard', 'retarded',
    'tranny', 'kike', 'spic', 'wetback', 'chink', 'gook', 'beaner', 'coon', 'dyke',
    'nazi', 'hitler', 'porn',
  ]);
  // Borne by no hero: names kept in reverence, judged on the
  // whole name alone, so Godfrey and Christian pass freely.
  const NAME_RESERVED = new Set(['god', 'jesus', 'christ', 'jesuschrist', 'yahweh', 'jehovah', 'satan', 'lucifer', 'devil']);
  const nameWords = (raw) => String(raw || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2').replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[0134578@!|]/g, (c) => NAME_LEET[c])
    .replace(/ph/g, 'f').replace(/v/g, 'u')
    .split(/[^a-z]+/).filter(Boolean);
  function nameProblem(raw) {
    const words = nameWords(raw);
    const squeezed = words.join('');
    if (NAME_RESERVED.has(squeezed)) {
      return 'That name is kept in reverence in the Vale, and no hero bears it. Choose another name, and the gate will open.';
    }
    for (const w of words) if (NAME_BANNED.has(w)) {
      return 'That name can’t be borne in the Vale — names here are kept clean and kind. Choose another, and the gate will open.';
    }
    if (NAME_BANNED.has(squeezed)) {
      return 'That name can’t be borne in the Vale — names here are kept clean and kind. Choose another, and the gate will open.';
    }
    return null;
  }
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
  function mintTicket(playerId, pulseAt = null) {
    const ticket = b64uEncode(crypto.randomBytes(24));
    tickets.set(ticket, { playerId, exp: Date.now() + cfg.ticketTtlMs, pulseAt });
    return ticket;
  }
  // -- The refresh bridge -----------------------------------------------------
  // The token itself is a secret the client holds; the server keeps
  // only its hash, so the database alone can never speak it. A
  // bridge is born at every entry and reborn — rotated — at every
  // resume: issuing replaces the stored row, and the old token dies
  // in that moment. Its expiry is the pulse cycle's own edge: the
  // moment the next proof falls due, plus the time allowed to
  // answer it, plus a small grace for the refresh itself.
  const hashResumeToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
  const resumeExpiry = (nextPulseAt) => nextPulseAt + cfg.pulseTimeoutMs + cfg.resumeGraceMs;
  function issueResumeToken(playerId, nextPulseAt) {
    const credId = store.credIdForPlayer(playerId);
    if (!credId) return null;
    const token = b64uEncode(crypto.randomBytes(32));
    store.setResume(playerId, credId, hashResumeToken(token), nextPulseAt, resumeExpiry(nextPulseAt));
    return token;
  }
  // A presented token, judged: the row it hashes to must exist, be
  // in its life, and still belong to the same hero and the same
  // passkey that hero answers with today. Anything doubtful is
  // refused and swept — the gate, and the full ceremony, wait there.
  function judgeResumeToken(token) {
    if (!token || typeof token !== 'string') return null;
    const rec = store.resumeByHash(hashResumeToken(token));
    if (!rec) return null;
    if (Date.now() > rec.expires_at || !store.getPlayer(rec.player_id)
      || store.credIdForPlayer(rec.player_id) !== rec.cred_id) {
      store.delResume(rec.player_id);
      return null;
    }
    return rec;
  }
  const getOptions = (s, credId) => ({
    challenge: s.challenge,
    rpId: cfg.rpId,
    allowCredentials: [{ type: 'public-key', id: credId }],
    userVerification: 'required',
    timeout: 120_000,
  });

  app.get('/healthz', (req, res) => res.json({ ok: true }));

  // Item 46 (Daniel, Jan 1, 2027): the graceful-update trigger.
  // The deploy calls this from INSIDE the droplet (docker exec,
  // loopback) before it recreates the container: the world
  // freezes, every hero is told the Vale is being renewed, pulse
  // deadlines stretch so nobody is punished for the pause, and
  // when the new server answers, the clients reset themselves
  // onto it. The door is credentialed from the environment like
  // every other secret, answers 404 to everyone else (including
  // when no credential is configured at all), and is never linked
  // or mentioned anywhere a player can reach.
  app.post('/internal/update', (req, res) => {
    const want = cfg.updateToken || '';
    const got = String(req.headers['x-update-token'] || '');
    if (!want || got.length !== want.length
      || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))) {
      return res.status(404).json({ error: 'not found' });
    }
    beginUpdate();
    return res.json({ ok: true, updating: true });
  });
  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));
  app.get('/author', (req, res) => res.sendFile(path.join(publicDir, 'author.html')));
  app.get('/privacy', (req, res) => res.sendFile(path.join(publicDir, 'privacy.html')));
  // Item 60: the guide's boon appendix reads its technicals from
  // the same generator the level-up choice uses — one truth, two
  // surfaces. Public and read-only: boon tables are the game's
  // own published rules.
  app.get('/boons', (req, res) => {
    const out = {};
    for (const [cls, pairs] of Object.entries(BOONS)) {
      out[cls] = pairs.map((pair, i) => ({
        lv: i + 2,
        bare: pair.length === 0, // item 69: an emptied rung, named as such
        opts: pair.map((b) => ({ name: b.name, desc: b.desc, spec: specOfBoon(b) })),
      }));
    }
    res.json(out);
  });
  app.get('/sponsor', (req, res) => res.sendFile(path.join(publicDir, 'sponsor.html')));

  // The public sponsor door: anyone may offer a notice — a name, an
  // email the payment link can reach, and up to 140 characters of
  // text, links refused as everywhere in the Vale. It lands in the
  // author's review queue like any hero's submission, marked as a
  // visitor's (player_id 0). The desk has a size: a handful awaiting
  // review per email, and a full queue turns new offers politely away.
  app.post('/ads/submit', (req, res) => {
    const name = cleanName(req.body?.name);
    const contact = cleanText(req.body?.contact).slice(0, 120).toLowerCase();
    const text = cleanText(req.body?.text);
    if (!name) return res.status(400).json({ error: 'Give the name the notice should carry.' });
    const adNp = nameProblem(name);
    if (adNp) return res.status(400).json({ error: adNp });
    if (!contact || !contact.includes('@')) return res.status(400).json({ error: 'An email address is needed — the payment link has to reach you.' });
    if (!text || text.length > 140) return res.status(400).json({ error: 'Notices run from a word to 140 characters.' });
    if (URL_RE.test(text)) return res.status(400).json({ error: 'Notices are words only — no links, ever.' });
    if (store.pendingContactCount(contact) >= 3 || store.pendingReviewTotal() >= 50) {
      return res.status(429).json({ error: 'The author’s desk is full just now — try again in a little while.' });
    }
    const ad = store.addAd(0, name, contact, text, Date.now());
    res.status(201).json({ ok: true, id: ad.id });
  });

  // A sponsor's own readership, behind the unguessable token the
  // notice received when it went live. The page shows ONLY that
  // notice's aggregate counts — daily reader counts and their
  // total, one count per hero per day; and since a hero is one
  // device's passkey, the page says plainly that devices are
  // what is counted (Daniel, Jan 1, 2027). No other notice, no
  // hero, no identity: there is nothing else to show, because
  // nothing else is kept.
  app.get('/ads/stats/:token', (req, res) => {
    const ad = store.adByToken(String(req.params.token || ''));
    if (!ad || ad.status !== 'live') return res.status(404).send('No notice answers to that link.');
    const rows = store.impressionsFor(ad.id);
    const total = rows.reduce((s, r) => s + r.humans, 0);
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const liveDay = new Date(ad.paid_at || ad.submitted_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const body = rows.length
      ? rows.map((r) => `<tr><td>${esc(r.day)}</td><td style="text-align:right">${r.humans}</td></tr>`).join('')
      : '<tr><td colspan="2">No readers counted yet.</td></tr>';
    res.set('Cache-Control', 'no-store');
    res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Your notice’s readers — Bot-Free World</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#101408;color:#e8e4cf;margin:0;padding:24px}main{max-width:520px;margin:0 auto;background:#f3e9c8;color:#33270f;border-radius:10px;padding:20px 22px}h1{font:600 20px Georgia,serif;margin:2px 0 8px}table{border-collapse:collapse;width:100%;margin-top:10px}td{border-top:1px solid #cbbd8d;padding:5px 4px}.small{color:#6d5c33;font-size:13.5px}</style></head>
<body><main><h1>Your notice’s readers</h1>
<div>“${esc(ad.text)}”</div>
<div class="small">— ${esc(ad.author || ad.player_name)} · on the board since ${liveDay} · it runs for good</div>
<p>Readers are counted <b>once per device, per day</b>. Every hero in the Vale is proven by a passkey, and a passkey lives on one device — so the Vale counts devices, not people: a player who opens the board on both a phone and a laptop counts as two readers that day, while each device counts only once, however often it opens the board. No record of who saw it is ever kept — only these daily counts exist.</p>
<table>${body}</table>
<p><b>${total}</b> reader-day${total === 1 ? '' : 's'} in all.</p>
</main></body></html>`);
  });

  // Register: create a character bound to a fresh passkey.
  app.post('/auth/register/start', (req, res) => {
    const name = cleanName(req.body?.name);
    const clsIn = req.body?.cls ?? req.body?.class;
    const cls = CLASS_NAMES.includes(clsIn) ? clsIn : null;
    if (!name) return res.status(400).json({ error: 'A name is required.' });
    const np = nameProblem(name);
    if (np) return res.status(400).json({ error: np });
    if (!cls) return res.status(400).json({ error: 'Choose a class.' });
    let color = Number(req.body?.color);
    if (!Number.isFinite(color)) { // derive a hue from the name when none is picked
      color = 0;
      for (const ch of name) color = (color * 31 + ch.charCodeAt(0)) % 360;
    }
    color = Math.abs(Math.floor(color)) % 360;
    // A hero's type is the class alone — creation has no kit step.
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
    // The arrival itself: if this newcomer finds no unclaimed plot
    // anywhere in the world, the world grows a town for them — here,
    // before their first step, so their welcome already holds it.
    maybeFoundTown(s.playerId);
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
    // A passkey can outlive its hero — that is the restart door: the
    // hero was swept, the credential kept. Such a passkey is told to
    // make a new hero (the recreate ceremony below), never handed a
    // ticket to an empty chair.
    if (!store.getPlayer(who.playerId)) return res.json({ needsHero: true, credId: who.credId });
    res.json({ ticket: mintTicket(who.playerId) });
  });

  // Resume: a refreshed page presents the bridge token its tab kept,
  // and — if the bridge stands — rejoins its own session with no
  // fresh ceremony. The ticket it receives carries the ORIGINAL
  // pulse anchor, so the next proof of presence falls due exactly
  // when it always would have; the bridge is rotated in the same
  // breath, and the presented token can never be spent twice. This
  // door mints nothing: a token exists only because a passkey
  // ceremony already happened, and it cannot be renewed except by
  // answering the pulse, in the world, with the passkey itself.
  app.post('/auth/resume', (req, res) => {
    const rec = judgeResumeToken(req.body?.token);
    if (!rec) return res.status(401).json({ error: 'That session has lapsed — enter with your passkey.' });
    const rt = issueResumeToken(rec.player_id, rec.next_pulse_at);
    if (!rt) return res.status(401).json({ error: 'That session has lapsed — enter with your passkey.' });
    res.json({ ticket: mintTicket(rec.player_id, rec.next_pulse_at), rt });
  });

  // Recreate: a heroless passkey (the restart state) binds itself to
  // a fresh hero. Same shape as registration, but the ceremony is an
  // assertion with the EXISTING credential — the proof that the same
  // person holds it — and the credential is re-pointed at the new
  // hero. A passkey that still HAS a hero is refused: enter, or start
  // over from inside the Vale.
  app.post('/auth/recreate/start', (req, res) => {
    const credId = String(req.body?.credId || '');
    const cred = store.getCredential(credId);
    if (!cred) return res.status(404).json({ error: 'Unknown passkey — register first.' });
    if (store.getPlayer(cred.player_id)) {
      return res.status(409).json({ error: 'That passkey still has a hero — enter with it, or start over from inside the Vale.' });
    }
    const name = cleanName(req.body?.name);
    const clsIn = req.body?.cls ?? req.body?.class;
    const cls = CLASS_NAMES.includes(clsIn) ? clsIn : null;
    if (!name) return res.status(400).json({ error: 'A name is required.' });
    const np = nameProblem(name);
    if (np) return res.status(400).json({ error: np });
    if (!cls) return res.status(400).json({ error: 'Choose a class.' });
    let color = Number(req.body?.color);
    if (!Number.isFinite(color)) {
      color = 0;
      for (const ch of name) color = (color * 31 + ch.charCodeAt(0)) % 360;
    }
    color = Math.abs(Math.floor(color)) % 360;
    const player = store.createPlayer(name, color, cls);
    const s = newSession('recreate', credId);
    pending.get(s.id).playerId = player.id;
    res.json({ session: s.id, publicKey: getOptions(s, credId) });
  });

  app.post('/auth/recreate/finish', (req, res) => {
    const s = takeSession(req.body?.session, 'recreate');
    if (!s) return res.status(400).json({ error: 'Recreation session expired — try again.' });
    const who = checkAssertion(s.credId, req.body?.response, s.challenge);
    if (!who) return res.status(401).json({ error: 'That passkey could not be verified.' });
    store.rebindCredential(s.credId, s.playerId);
    // The arrival itself, as at registration: if this newcomer finds
    // no unclaimed plot anywhere, the world grows a town for them.
    maybeFoundTown(s.playerId);
    res.json({ credId: s.credId, playerId: s.playerId, ticket: mintTicket(s.playerId) });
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
  const adView = (a) => ({
    id: a.id, by: a.player_name, author: a.author || a.player_name, contact: a.contact || null, hero: a.player_id > 0,
    text: a.text, status: a.status, submitted_at: a.submitted_at, decided_at: a.decided_at,
    paid_at: a.paid_at, run_until: a.run_until, stripe_url: a.stripe_url || null,
    stats_token: a.stats_token || null,
    readers: a.status === 'live' ? store.impressionsTotal(a.id) : 0,
  });

  app.get('/author/api/list', requireAuthor, (req, res) => {
    res.json({
      review: store.adsByStatus('pending_review').map(adView),
      requested: store.adsByStatus('payment_requested').map(adView),
      ads: store.recentAds().map(adView),
      stripe: { configured: stripeConfigured(), priced: stripePriced(), priceCents: stripePriced() ? cfg.adPriceCents : null },
    });
  });

  // The author's eye on the plantings of the world: every garden
  // row and wild lamp — what it is, where it stands, whose hand
  // planted it, which town's country holds it, and whether it
  // drinks or sleeps. And the author's hand: a planting may be
  // removed, which returns its tile to the wild, exactly as if it
  // had never been planted. (This keeping, and this power, are
  // disclosed on /privacy in the same words.)
  app.get('/author/api/plantings', requireAuthor, (req, res) => {
    const now = Date.now();
    const rows = store.allPlantings().map((pl) => {
      const town = (pl.home_town_id && world.towns.find((t) => t.id === pl.home_town_id)) || homeTownAt(pl.x, pl.y);
      const planter = pl.planter_id ? store.getPlayer(pl.planter_id) : null;
      return {
        id: pl.id, kind: pl.plot_id >= 0 ? 'garden' : 'wild', type: pl.type,
        x: pl.x, y: pl.y, town: town ? town.name : '',
        planter: planter ? planter.name : null,
        stage: stageOf(pl, now), watered: isWatered(pl, now),
      };
    });
    res.json({ plantings: rows });
  });

  app.post('/author/api/plantings/remove', requireAuthor, (req, res) => {
    const pl = store.plantingById(Number(req.body?.id));
    if (!pl) return res.status(404).json({ error: 'No such planting.' });
    store.removePlanting(pl.id);
    res.json({ ok: true, id: pl.id });
  });

  // Item 47: flagged names wait here, and the author's rename is
  // the remedy — the new name passes the same fence, the hero
  // plays on under it (a live hero's name changes where they
  // stand), and the flags resolve.
  app.get('/author/api/nameflags', requireAuthor, (req, res) => {
    res.json({ flags: store.openNameFlags() });
  });
  app.post('/author/api/rename', requireAuthor, (req, res) => {
    const pid = Number(req.body?.playerId);
    const name = cleanName(req.body?.name);
    if (!pid || !name) return res.status(400).json({ error: 'A hero and a fitting name are both needed.' });
    const np = nameProblem(name);
    if (np) return res.status(400).json({ error: np });
    if (!store.getPlayer(pid)) return res.status(404).json({ error: 'No such hero.' });
    store.renamePlayer(pid, name);
    store.resolveNameFlags(pid, 'Renamed to ' + name, Date.now());
    const live = players.get(pid);
    if (live) live.name = name;
    res.json({ ok: true, playerId: pid, name });
  });

  // The pipeline, driven by the author's hand: approve (which asks
  // for payment — minting a Stripe checkout link when Stripe is
  // configured and priced), mark payment received (which posts the
  // notice for good), or reject. The webhook can speak the "paid"
  // word too; both roads end at the same posting.
  app.post('/author/api/decide', requireAuthor, async (req, res) => {
    const ad = store.getAd(Number(req.body?.id));
    if (!ad) return res.status(404).json({ error: 'No such submission.' });
    const now = Date.now();
    const action = req.body?.action;
    if (action === 'approve') {
      if (ad.status !== 'pending_review') return res.status(409).json({ error: 'That notice is not awaiting review.' });
      let updated = store.adRequestPayment(ad.id, now);
      let note = null;
      if (stripeReady()) {
        try {
          const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            line_items: [{
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: cfg.adPriceCents,
                product_data: { name: 'Sponsored notice — Bot-Free World', description: 'Seven days on the notice board of the Vale.' },
              },
            }],
            metadata: { ad_id: String(ad.id) },
            success_url: `${cfg.origins[0]}/sponsor?paid=1`,
            cancel_url: `${cfg.origins[0]}/sponsor?paid=0`,
          });
          updated = store.adSetSession(ad.id, session.id, session.url);
        } catch (err) {
          console.log(`[stripe] checkout session failed for notice ${ad.id}: ${err.message}`);
          note = 'Stripe would not mint a payment link just now. The notice waits under “awaiting payment” — send word another way, or mark payment received when it lands.';
        }
      }
      return res.json({ ad: adView(updated), note });
    }
    if (action === 'paid') {
      if (ad.status !== 'payment_requested') return res.status(409).json({ error: 'That notice is not awaiting payment.' });
      return res.json({ ad: adView(ensureStatsToken(store.adPaid(ad.id, now))) });
    }
    if (action === 'reject') {
      if (ad.status !== 'pending_review' && ad.status !== 'payment_requested') {
        return res.status(409).json({ error: 'That notice can no longer be rejected.' });
      }
      return res.json({ ad: adView(store.adReject(ad.id, now)) });
    }
    res.status(400).json({ error: 'action must be approve, paid, or reject.' });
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
    wss.handleUpgrade(req, socket, head, (ws) => attachPlayer(ws, rec.playerId, rec));
  });

  // Remember where a hero stands, so leaving is only ever a pause:
  // written when they disconnect, on a slow autosave while they play,
  // and whenever they answer the presence pulse.
  function savePos(p) {
    try { store.setLastPos(p.id, p.x, p.y); } catch { /* the world is closing; the last save stands */ }
  }

  // Self-delete: a hero erases themselves, from inside their own
  // live, passkey-proven session — no other door exists, and no one
  // can do it for them or to them. The store sweeps every table; here
  // we sweep the memory (presence, memory-of-country, outstanding
  // tickets and ceremonies), tell the client to forget its notes,
  // and close the door behind them. The same passkey may afterwards
  // register a fresh hero — nothing of the old one remains to stop it.
  function deleteHero(p) {
    // A failed sweep must never be silent (Daniel, Dec 31, 2026):
    // the store sweep is one transaction, so a throw leaves the
    // hero whole — say so in plain words and keep the door open.
    const credId = store.credIdForPlayer(p.id);
    try {
      store.deletePlayer(p.id);
    } catch (e) {
      console.error('delete failed for hero', p.id, e);
      sendNote(p, 'Deleting your hero did not happen — your hero is untouched. Try again, and if it keeps failing, tell the author.');
      return;
    }
    if (players.get(p.id) === p) players.delete(p.id);
    pulses.delete(p.id);
    zoneNotes.delete(p.id);
    seenByPlayer.delete(p.id);
    seenDirty.delete(p.id);
    for (const [t, rec] of tickets) if (rec.playerId === p.id) tickets.delete(t);
    for (const [id, s] of pending) if ((credId && s.credId === credId) || s.playerId === p.id) pending.delete(id);
    try { p.ws.send(JSON.stringify({ t: 'deleted' })); } catch { /* already gone */ }
    try { p.ws.close(); } catch { /* already gone */ }
  }

  // Start over: the hero is swept exactly as in a delete — every
  // player-keyed row, the plot released, the founded towns' founder
  // unnamed, gifts already in a chest staying the town's — BUT the
  // passkey credential survives. The player lands in hero creation
  // and binds the same passkey to a fresh hero (the recreate
  // ceremony). The difference from delete is one row and one door:
  // the credential row stays, and creation, not the landing, waits.
  function restartHero(p) {
    // As in deleteHero: a failed sweep is spoken, never silent.
    try {
      store.restartPlayer(p.id);
    } catch (e) {
      console.error('restart failed for hero', p.id, e);
      sendNote(p, 'Starting over did not happen — your hero is untouched. Try again, and if it keeps failing, tell the author.');
      return;
    }
    if (players.get(p.id) === p) players.delete(p.id);
    pulses.delete(p.id);
    zoneNotes.delete(p.id);
    seenByPlayer.delete(p.id);
    seenDirty.delete(p.id);
    for (const [t, rec] of tickets) if (rec.playerId === p.id) tickets.delete(t);
    for (const [id, s] of pending) if (s.playerId === p.id) pending.delete(id);
    try { p.ws.send(JSON.stringify({ t: 'restarted' })); } catch { /* already gone */ }
    try { p.ws.close(); } catch { /* already gone */ }
  }

  function attachPlayer(ws, playerId, ticketRec = null) {
    const row = store.getPlayer(playerId);
    if (!row) { ws.close(); return; }
    const old = players.get(playerId);
    if (old) { try { old.ws.terminate(); } catch { /* already gone */ } }
    // Newcomers always spawn in the most recently created town — the
    // frontier, where the unclaimed land is. Returning players wake
    // where they left off (below); the Vale's green is the fallback.
    const fresh = !row.spawned;
    const homeTown = fresh ? world.towns[world.towns.length - 1] : null;
    const pos = spawnPoint(homeTown ? { x: homeTown.cx, y: homeTown.cy } : VILLAGE);
    if (fresh) store.markSpawned(playerId);
    // A returning hero wakes where they left the world, when the
    // spot still stands — walkable, inside the world, nothing solid
    // grown over it. The light there is whatever it is by then;
    // position is position. Anything doubtful falls back to the
    // green, as it always has.
    const lastSpot = !fresh && Number.isFinite(row.last_x) && Number.isFinite(row.last_y)
      && row.last_x >= 0 && row.last_y >= 0 && row.last_x < world.w && row.last_y < world.h
      && canStand(row.last_x, row.last_y, ACTOR_R, false, Date.now())
      ? { x: row.last_x, y: row.last_y } : null;
    const hs = store.homesteadByOwner(playerId);
    // Gear: named things, held as rows. A soul holding no gear at all
    // is new here — the starters are items like everything else in
    // the Vale: a Hedge Knife and a Cloth Coat, already in hand.
    let gear = store.gearOf(playerId);
    let weaponItemId = row.weapon_item ?? null, armorItemId = row.armor_item ?? null;
    if (!gear.length) {
      const w = store.addGear('hedge-knife', { ownerId: playerId });
      const a = store.addGear('cloth-coat', { ownerId: playerId });
      store.setEquipped(playerId, 'weapon', w.id);
      store.setEquipped(playerId, 'armor', a.id);
      weaponItemId = w.id; armorItemId = a.id;
      gear = store.gearOf(playerId);
    }
    const wRow = gear.find((g) => g.id === weaponItemId) || null;
    const aRow = gear.find((g) => g.id === armorItemId) || null;
    const p = {
      id: playerId, name: row.name, color: row.color, cls: row.class,
      level: row.level, xp: row.xp, renown: row.renown,
      boons: JSON.parse(row.boons || '[]'), pending: row.pending_levels || 0,
      overflow: row.overflow || 0,
      wItem: wRow, aItem: aRow,
      wDef: wRow ? WEAPON_BY_ID[wRow.def] : FISTS, aDef: aRow ? ARMOR_BY_ID[aRow.def] : NO_ARMOR,
      pouch: row.acorn_pouch ?? row.acorns,
      x: lastSpot ? lastSpot.x : pos.x + 0.5, y: lastSpot ? lastSpot.y : pos.y + 0.5, face: { x: 0, y: 1 }, hp: 0,
      input: { x: 0, y: 0 }, lastMvAt: Date.now(),
      atkCdUntil: 0, actCdUntil: 0, pickCdUntil: 0, swingAt: 0,
      // A hero arriving through the refresh bridge inherits the
      // pulse anchor their session already carried — the cadence
      // is anchored to the last proof of presence, never to the
      // refresh. A ceremony's ticket carries no anchor: a fresh
      // interval runs from this entry, as it always has.
      lastCombatAt: 0,
      nextPulseAt: ticketRec && Number.isFinite(ticketRec.pulseAt) ? ticketRec.pulseAt : Date.now() + cfg.pulseIntervalMs,
      pulseDeferredSince: 0,
      seed: 'sapling', seeds: store.seedsOf(playerId), arrows: store.stackCount(playerId, 'arrow'),
      plotId: hs ? hs.plot_id : -1, ws,
    };
    p.fx = fxOf(p);
    p.hp = maxHp(p);
    loadSeen(playerId);
    players.set(playerId, p);
    // Every entry is handed the refresh bridge for its own session:
    // the token rides the welcome, the server keeps only its hash.
    const rt = issueResumeToken(playerId, p.nextPulseAt);
    ws.send(JSON.stringify({
      t: 'w', id: playerId, map: terrain.str, mw: world.w, mh: world.h,
      pl: world.plots.map((pl) => [pl.x, pl.y]), obj: objList,
      tw: townWire(), rg: regionWire(), sn: seenWire(playerId),
      rt,
    }));
    sendInv(p);
    sendCareNotes(p); // item 48C: who tended your garden while you were away
    // A bridge crossed late: if the proof already fell due while
    // the page was away, the asking happens now, on rejoining —
    // the cadence does not bend for a refresh. Danger still
    // defers it, under the same law as always, with the deferral
    // clock running from the original due moment.
    if (p.nextPulseAt <= Date.now()) {
      if (inDanger(p, Date.now())) p.pulseDeferredSince = p.nextPulseAt;
      else firePulse(p, Date.now());
    }
    ws.on('message', (data) => onMessage(p, data));
    ws.on('close', () => { if (players.get(playerId) === p) { players.delete(playerId); savePos(p); } pulses.delete(playerId); zoneNotes.delete(playerId); try { saveSeen(playerId); } catch { /* the world is closing; the periodic flush has it */ } });
    ws.on('error', () => { /* close follows */ });
  }

  function onMessage(p, data) {
    let msg;
    try { msg = JSON.parse(String(data)); } catch { return; }
    const now = Date.now();
    // Item 46: while the world is held for renewal, only a pulse
    // answer is heard. Every other word — a step, a swing, a deed —
    // waits for the new world, so nothing is taken mid-freeze and
    // nothing is lost mid-swing.
    if (updating && msg.t !== 'pulse') return;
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
    } else if (msg.t === 'gwaterall') {
      // The garden view's own whole-garden watering: the deed, then
      // the view re-rendered. (The drawer's old 'waterall' message
      // died with item 30 — watering lives at the garden now.)
      waterWholeGarden(p, now);
      if (plotIdAt(Math.floor(p.x), Math.floor(p.y)) >= 0) openGardenView(p);
    } else if (msg.t === 'gopen') {
      openGardenView(p);
    } else if (msg.t === 'wildplant') {
      wildPlantDeed(p, msg.seed, now);
    } else if (msg.t === 'gplant') {
      gardenPlant(p, msg, now);
      if (plotIdAt(Math.floor(p.x), Math.floor(p.y)) >= 0) openGardenView(p); // the view re-renders from the ground truth
    } else if (msg.t === 'gwater') {
      gardenWater(p, msg, now);
      if (plotIdAt(Math.floor(p.x), Math.floor(p.y)) >= 0) openGardenView(p);
    } else if (msg.t === 'gharvest') {
      gardenHarvest(p, msg, now);
      if (plotIdAt(Math.floor(p.x), Math.floor(p.y)) >= 0) openGardenView(p);
    } else if (msg.t === 'gclear') {
      gardenClear(p, msg, now);
      if (plotIdAt(Math.floor(p.x), Math.floor(p.y)) >= 0) openGardenView(p);
    } else if (msg.t === 'release') {
      releaseDeed(p, Date.now());
    } else if (msg.t === 'hname') {
      nameHome(p, msg.text);
    } else if (msg.t === 'board') {
      // One shared board for the whole world: every town's post opens it.
      if (boardNear(p)) sendBoard(p);
      else sendNote(p, 'The notice board stands at the green, in every town.');
    } else if (msg.t === 'chestgive') {
      chestGive(p, String(msg.item || ''));
    } else if (msg.t === 'tend') {
      tendPour(p, now);
    } else if (msg.t === 'chesttake') {
      chestTake(p, String(msg.item || ''));
    } else if (msg.t === 'equip') {
      equipItem(p, msg.id);
    } else if (msg.t === 'eat') {
      eatItem(p, String(msg.item || ''), now);
    } else if (msg.t === 'toss') {
      tossItem(p, String(msg.item || ''), now);
    } else if (msg.t === 'boon') {
      chooseBoon(p, Number(msg.i) || 0);
    } else if (msg.t === 'chestgivegear') {
      chestGiveGear(p, msg.id);
    } else if (msg.t === 'chesttakegear') {
      chestTakeGear(p, msg.id);
    } else if (msg.t === 'ad') {
      submitAd(p, msg.text);
    } else if (msg.t === 'delhero') {
      deleteHero(p);
    } else if (msg.t === 'restart') {
      restartHero(p);
    } else if (msg.t === 'flagname') {
      // Item 47: a name flagged for the author. The flag is all
      // that happens — no mark on the hero, no word to them; the
      // author judges, and the author's rename is the remedy.
      const target = store.getPlayer(Number(msg.pid));
      if (!target || target.id === p.id) return;
      if (store.addNameFlag(target.id, p.id, Date.now())) {
        sendNote(p, 'Word sent. The author will weigh that name.');
      } else {
        sendNote(p, 'You have already sent word about that name.');
      }
    } else if (msg.t === 'pulse') {
      answerPulse(p, msg);
    }
    // Item 42 (the 500-hero perf test): the homestead array rides
    // the state feed on CHANGE, not on every tick — a deed that can
    // touch a plot, a planting, or a home's name advances the
    // version, and every hero's next state carries the fresh whole.
    // (A slow staggered refresh in buildState covers the hour-scale
    // changes no deed makes: growth, ripening, a drink running out.)
    if (msg.t === 'act' || msg.t === 'gplant' || msg.t === 'gwater' || msg.t === 'gwaterall' || msg.t === 'gharvest' || msg.t === 'gclear' || msg.t === 'release' || msg.t === 'hname' || msg.t === 'delhero' || msg.t === 'restart') hsVer++;
  }

  // -- combat -----------------------------------------------------------------
  // A strike is whatever the equipped thing does. A blade swings —
  // an arc in the facing, the hit resolving inside it, seen by
  // everyone nearby. A bow looses a real arrow: server-simulated,
  // stopped by tiles, spent on the first monster it meets, costing
  // one arrow from the pack. A sling throws the stones that lie free
  // where they fall. Cooldown, reach, and range are the weapon's own.
  const projectiles = [];
  // The cosine of the angle between a facing (fx, fy) and the
  // direction to a target (dx, dy). A target standing in the
  // striker's own spot has no direction to miss by.
  function arcDot(fx, fy, dx, dy) {
    const d = Math.hypot(dx, dy);
    if (d <= POINT_BLANK) return 1; // grappling distance: no direction to miss by (item 51)
    let fl = Math.hypot(fx, fy);
    if (fl <= 0.01) { fx = 0; fy = 1; fl = 1; } // an unformed facing faces south, as at spawn
    return (dx * fx + dy * fy) / (d * fl);
  }

  function strike(p, now) {
    if (now < p.atkCdUntil) return;
    const w = p.wDef || FISTS;
    const haste = p.fx && p.fx.haste ? p.fx.haste : 0;
    if (w.ranged) {
      if (w.ammo === 'arrow' && p.arrows <= 0) {
        p.atkCdUntil = now + 600;
        return sendNote(p, 'Your quiver is empty. Arrows are found things: cut shafts at a coppice, gather them from goblins and wolves, look in caches — or hope a neighbor left some in the chest.');
      }
      p.atkCdUntil = now + Math.round(w.cd * (1 - haste));
      p.swingAt = now;
      if (w.ammo === 'arrow') {
        store.takeStack(p.id, 'arrow', 1);
        p.arrows = store.stackCount(p.id, 'arrow');
      }
      const fl = Math.hypot(p.face.x, p.face.y) || 1;
      projectiles.push({
        x: p.x, y: p.y, vx: (p.face.x / fl) * PROJ_SPEED, vy: (p.face.y / fl) * PROJ_SPEED,
        owner: p.id, dmg: effAtk(p), kind: w.kind === 'sling' ? 1 : 0,
        left: w.range + (p.fx && p.fx.bow ? p.fx.bow : 0),
      });
      return;
    }
    p.atkCdUntil = now + Math.round(w.cd * (1 - haste));
    p.swingAt = now;
    // Reach is a real distance, and the arc is a hard law: only a
    // monster inside the facing cone can be struck at all. Among
    // those the swing takes the nearest, the truest-aimed first.
    let target = null, bestScore = Infinity;
    const effReach = w.reach + HERO_REACH_BONUS; // the weapon, plus the hero's arm (item 51)
    for (const m of monsters) {
      if (m.deadUntil > now) continue;
      const dx = m.x - p.x, dy = m.y - p.y;
      const d = Math.hypot(dx, dy);
      if (d > effReach) continue;
      const dot = arcDot(p.face.x, p.face.y, dx, dy);
      if (dot < HERO_ARC_DOT) continue; // outside the arc — behind you, it is simply not hit
      const score = d - dot * 0.25;
      if (score < bestScore) { bestScore = score; target = m; }
    }
    if (!target) return;
    hurtMonster(p, target, Math.max(1, effAtk(p) - MONSTER_KINDS[target.kind].def), now);
  }

  function hurtMonster(p, m, dmg, now) {
    if (p) {
      p.lastCombatAt = now; // a blow dealt is combat, for the pulse's sake
      // The fight remembers who stood in it (item 14): when the
      // beast falls, the standing is shared with its strikers and
      // with everyone close enough to have been in the fight.
      if (!m.hitters) m.hitters = new Set();
      m.hitters.add(p.id);
    }
    m.hp -= dmg;
    if (m.hp > 0) {
      // The Iron Pot's signature: a fair chance the blow CONKS the
      // foe — it stands dazed, neither chasing nor biting, while the
      // stars clear. (Checked here, on a landed hit that did not fell.)
      if (p && p.wDef && p.wDef.daze && Math.random() < p.wDef.daze) {
        m.dazedUntil = now + (p.wDef.dazeMs || 1500);
        sendNote(p, `Conked! The ${MONSTER_KINDS[m.kind].name} reels, dazed.`);
      }
      return;
    }
    killMonster(p, m, now);
  }

  // The fall of a monster: light standing for whoever felled it, the
  // things it carried, and a slow return — slower still for alphas.
  // hp stays at/below zero while dead; tickMonsters restores it when
  // the respawn moment arrives (at the fresh position chosen here).
  function killMonster(p, m, now) {
    const spec = MONSTER_KINDS[m.kind];
    // The ground where a foe fell stays lit — hours for a common
    // kill, wider and longer for an alpha. And an alpha's fall buys
    // its whole country peace: the zone stops drinking light while
    // it lies dead and for a day's grace after. The stamp is laid
    // where the body fell, before the body is moved to its return.
    const fallX = m.x, fallY = m.y; // where the beast fell — the fight's ground, before the body is re-homed
    stampLight(m.x, m.y, m.alpha ? 6 : 4.5, now + cfg.killLightMs);
    if (m.alpha && m.zone) { alphaPeace[m.zone.name] = now; darkDirty = true; }
    // A busy zone's fallen return sooner (item 14): company keeps
    // the country stirred. Alphas return on their own slow clock,
    // company or no — their scarcity is by design.
    const busy = m.zone ? heroesInZone(m.zone) : 0;
    m.deadUntil = now + (m.alpha ? ALPHA_RESPAWN_MS : Math.round(spec.respawnMs * (busy >= 2 ? 0.75 : 1)));
    const pos = m.alpha ? alphaSpawnPos(m.zone) : monsterSpawnPos(m.kind, m.zone);
    if (pos) {
      m.x = pos.x + 0.5; m.y = pos.y + 0.5; m.home = pos;
      applyBandScale(m, spec, pos.x, pos.y); // the new home's band re-makes the body
    }
    if (!p) { if (m.hitters) m.hitters.clear(); return; }
    // Kills are shared, not stolen (item 14): everyone who struck
    // the beast, and everyone standing within the fight's reach
    // when it fell, gains the FULL standing — and the seed roll is
    // made for each of them. Gear stays singular: what the beast
    // carried falls to the one who felled it, as it always has —
    // the chest and giving are how gear travels.
    const xpEach = Math.max(1, Math.round(spec.xp * (m.alpha ? 3 : 1) * (m.xpMul || 1)));
    const parts = [];
    for (const q of players.values()) {
      if ((m.hitters && m.hitters.has(q.id)) || Math.hypot(q.x - fallX, q.y - fallY) <= 6) parts.push(q);
    }
    if (!parts.includes(p)) parts.push(p);
    for (const q of parts) {
      awardStanding(q, xpEach, now);
      const qLuck = CLASSES[q.cls].luck * (1 + (q.fx && q.fx.luck ? q.fx.luck : 0));
      // A nuisance driven off sometimes drops a seed it was carrying —
      // the wilds provide, for those who walk them.
      if (spec.seedDrop && Math.random() < spec.seedDrop * qLuck) {
        const type = spec.seedType || PLANT_TYPES[Math.floor(Math.random() * PLANT_TYPES.length)];
        const n = m.kind === 3 ? 2 : 1;
        q.seeds[type] = store.addSeed(q.id, type, n);
        sendNote(q, `The ${spec.name} dropped ${n > 1 ? `${n} ${SEED_NOUN[type][1]}` : SEED_NEED[type]}.`);
      }
      if (q !== p) sendNote(q, `The ${spec.name} falls — and the standing is shared with all who stood in the fight.`);
    }
    if (m.hitters) m.hitters.clear();
    const luck = CLASSES[p.cls].luck * (1 + (p.fx && p.fx.luck ? p.fx.luck : 0));
    rollDrops(p, m.alpha ? ALPHA_DROPS[m.kind] : DROP_TABLE[m.kind], spec.name, luck, m.alpha || null);
  }

  function rollDrops(p, table, foeName, luck, alphaName) {
    if (!table) return;
    for (const [defId, chance] of table.gear || []) {
      if (Math.random() >= chance * luck) continue;
      const def = WEAPON_BY_ID[defId] || ARMOR_BY_ID[defId];
      if (!def) continue;
      store.addGear(defId, { ownerId: p.id });
      sendInv(p);
      sendNote(p, alphaName
        ? `${alphaName} falls — and leaves the ${def.name}. It is in your pack.`
        : `The ${foeName} dropped the ${def.name} — find it in your pack.`);
    }
    const ar = table.arrows;
    if (ar && ar.length && Math.random() < ar[0] * luck) {
      const n = ar[1] + Math.floor(Math.random() * (ar[2] - ar[1] + 1));
      p.arrows = store.addStack(p.id, 'arrow', n);
      sendNote(p, `${n} arrows, gathered from the ${foeName}.`);
    }
  }

  // Arrows fly in the same tick as everything else: sub-stepped so a
  // fast shaft cannot tunnel through a tree, stopped by solid tiles
  // and standing objects, spent on the first monster it meets.
  function tickProjectiles(now) {
    const dt = TICK_MS / 1000;
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const pr = projectiles[i];
      let alive = true;
      const steps = 6;
      for (let s = 0; s < steps && alive; s++) {
        pr.x += (pr.vx * dt) / steps;
        pr.y += (pr.vy * dt) / steps;
        pr.left -= (Math.hypot(pr.vx, pr.vy) * dt) / steps;
        const tx = Math.floor(pr.x), ty = Math.floor(pr.y);
        if (objSolidAt(tx, ty) || !FLOOR.has(tileAt(tx, ty))) { alive = false; break; }
        for (const m of monsters) {
          if (m.deadUntil > now) continue;
          const dx = m.x - pr.x, dy = m.y - pr.y;
          if (dx * dx + dy * dy < 0.45 * 0.45) {
            hurtMonster(players.get(pr.owner) || null, m, Math.max(1, pr.dmg - MONSTER_KINDS[m.kind].def), now);
            alive = false;
            break;
          }
        }
        if (pr.left <= 0) alive = false;
      }
      if (!alive) projectiles.splice(i, 1);
    }
  }

  // -- interacting with the place ----------------------------------------------
  // One resolver answers both "what does Use do here?" (doAct) and
  // "what should the prompt bar promise?" (the state feed), so the
  // promise and the deed can never drift apart. Ranges are float
  // distances from where collision actually stops the actor.
  // The plot's square index (row-major over the plot), for the
  // garden view's focus: Use on a square opens the view ON it.
  function plotFocus(plotId, tx, ty) {
    const plot = world.plots.find((pl) => pl.plot_id === plotId);
    if (!plot) return -1;
    return (ty - plot.y) * PLOT_W + (tx - plot.x);
  }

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
        const nm = plantingDisplay(planting);
        // Item 74 (Daniel, Jan 1, 2027): no harvest when there's
        // nothing to harvest. The offer appears only when
        // produce is genuinely due and the plant is drinking —
        // the same test gardenHarvest enforces — and otherwise
        // the square's state speaks instead (dry → water first;
        // still bearing → the garden sheet, which says so).
        if (stage >= 2 && isWatered(planting, now) && now - (planting.last_yield_at || 0) >= cfg.produceMs) return { kind: 'harvest', label: 'Harvest your ' + nm + ' — this square; the plant stays' };
        if (!isWatered(planting, now)) return { kind: 'water', label: 'Water your ' + nm + ' — it is dry' };
        if (isThirsty(planting, now)) return { kind: 'water', label: 'Water your ' + nm };
        // Nothing urgent asks for the hands: Use opens the garden
        // view on this very square (item 27, Daniel, Jan 1, 2027).
        return { kind: 'openplot', label: 'Tend the garden', focus: plotFocus(plotId, tx, ty) };
      }
      if (store.countPlantings(plotId) >= MAX_PLANTS_PER_PLOT) {
        return { kind: 'note', label: 'This plot is full', note: 'This plot is full — clear a square first, if you want the room.' };
      }
      // A free square of his own plot: HE picks what grows there
      // (item 27, Daniel, Jan 1, 2027 — the item-23 auto-follow is
      // retired). Use opens the garden view on this square, where
      // the chooser names every plantable the pouch holds; nothing
      // plants until he chooses.
      return { kind: 'openplant', label: 'Plant — choose what grows here', focus: plotFocus(plotId, tx, ty) };
    }
    // A neighbor's plot: watering is the kindness the Vale remembers.
    if (planting) {
      if (isThirsty(planting, now)) return { kind: 'water', label: 'Water the garden' };
      return { kind: 'openplot', label: 'Visit the garden', focus: plotFocus(plotId, tx, ty) };
    }
    const owner = store.getPlayer(hs.owner_id);
    return {
      kind: 'openplot', label: `${owner ? owner.name : 'A neighbor'}’s homestead`,
      focus: plotFocus(plotId, tx, ty),
    };
  }

  // -- wild planting ---------------------------------------------------
  // A seed may also go into the wild country itself: open grass or
  // forest floor, beyond every town's heart, off the paths and the
  // plots and the kept places. A wild planting is a lamp in the
  // making — while it is tended and watered it holds a little light
  // against the dark; untended, it sleeps, and wakes when watered.
  // Anyone's can may water it; only its planter may release it.
  function wildGroundRefusal(x, y) {
    const t = tileAt(x, y);
    if (t !== '.' && t !== 'f') return 'Seeds want open grass or forest floor — not path, water, rock, or worked ground.';
    if (objSolidAt(x, y)) return 'Something stands here already.';
    if (store.plantingAt(x, y)) return 'Something is already planted here.';
    if (inNook(x, y)) return 'Not here — this is the troll’s country, and the fellowship’s.';
    if ((x === STONE_POS.x && y === STONE_POS.y) || (x === GATE_TILE.x && y === GATE_TILE.y)
      || STONES.some((s) => s.x === x && s.y === y)) {
      return 'Not here — this ground is kept for the promise and the fellowship.';
    }
    for (const t2 of world.towns) {
      const dx = x - t2.cx, dy = y - t2.cy;
      if (dx * dx + dy * dy <= HEART_R * HEART_R) return 'Too close to the green — the wilds begin beyond the town’s heart.';
    }
    return '';
  }
  function wildSpacingRefusal(x, y) {
    for (const pl of store.allPlantings()) {
      if (Math.max(Math.abs(pl.x - x), Math.abs(pl.y - y)) < WILD_SPACING) {
        return 'Too close to another planting — wild things need breathing room, a couple of tiles at least.';
      }
    }
    return '';
  }
  function wildAction(p, planting, now) {
    const nm = plantingDisplay(planting);
    // Item 64: a grown, watered wild tree bearing fruit offers
    // the shake-down first — for ANY hero, under the forage law
    // (it is a wild tree, not a garden square; item 55's keeper
    // law guards the planted beds, and this harms the tree not
    // at all). After your gather, the offer falls through to
    // water and release as before.
    if (treeFruitReadyFor(p, planting, now)) {
      return { kind: 'treefruit', label: `Shake down the ${nm}’s acorns — this tree` };
    }
    if (isThirsty(planting, now)) {
      return { kind: 'water', label: isWatered(planting, now) ? 'Water the wild ' + nm : 'Water the wild ' + nm + ' — it sleeps, dry' };
    }
    // Item 57: a golden oak is never released — it is a landmark.
    // The offer itself says so, standing at the tree.
    if (planting.golden) {
      return { kind: 'note', label: 'A golden oak — a landmark', note: 'A golden oak, planted to be seen and to stay. It may be watered and its fruit shaken down like any tree, but no hand releases or fells it.' };
    }
    // His own wild planting, content and drinking: the contextual
    // deed here is the release (item 30, Daniel, Jan 1, 2027 — it
    // lived in the pack panel; it belongs standing on the planting).
    // Since item 35 the label carries the whole truth on its face:
    // release REMOVES the planting, for good — and once armed, the
    // prompt itself asks for the second, deliberate Use.
    if (planting.planter_id === p.id) {
      if (p.releaseArm && p.releaseArm.id === planting.id && now < p.releaseArm.until) {
        return { kind: 'release', label: 'Use again — your wild ' + nm + ' will be gone for good' };
      }
      return { kind: 'release', label: 'Release your wild ' + nm + ' — it will be gone for good' };
    }
    const whose = planting.planter_id ? 'A wild ' + nm + ', planted by another hand' : 'A wild ' + nm + ', growing free';
    return { kind: 'note', label: whose, note: whose + ' — it drinks deep still, and holds its light.' };
  }
  // What Use offers on open wild ground: the planting of the seed in
  // hand, or the plain reason it cannot be — no seed, no room, or
  // the planter's measure already full.
  function wildPlantAction(p, tx, ty) {
    if (wildGroundRefusal(tx, ty)) return null;
    const sp = wildSpacingRefusal(tx, ty);
    if (sp) return { kind: 'note', label: 'Too close to another planting', note: sp };
    if (store.countWildPlantings(p.id) >= wildCapFor(p.level)) {
      return {
        kind: 'note', label: 'Your wild plantings are at their measure',
        note: `You tend ${wildCapFor(p.level)} wild plantings — the measure for a hero of your level. Release one (Use offers it, standing on the planting — it will be gone) to plant another.`,
      };
    }
    // Item 65 (Daniel, Jan 1, 2027): the wild gets the chooser
    // too — one planting flow, one rule, everywhere. The offer no
    // longer names the hand's resting kind (the item-52 pack
    // chips' last job); Use opens the chooser, the pouch is read
    // fresh, and what the player picks is what goes in the
    // ground. An empty pouch still gets the plain note.
    const holds = PLANT_TYPES.some((t) => p.seeds[t] > 0)
      || store.stackCount(p.id, 'berries') > 0
      || store.stacksLike(p.id, 'cut:').length > 0
      || (p.pouch || 0) > 0; // item 57: a golden acorn is plantable too
    if (!holds) {
      return {
        kind: 'note', label: `Plant ${PLANT_LABEL[p.seed]} here — needs ${SEED_NEED[p.seed]}`,
        note: `No ${SEED_NOUN[p.seed][1]} in your pouch. ${SEED_WHERE[p.seed]} Nothing grows from nothing.`,
      };
    }
    return { kind: 'wildpick', label: 'Plant in the wild — choose what grows here' };
  }

  // The wild chooser's feed (item 65): what the pouch holds that
  // can grow, read fresh at the moment of choosing — the seed
  // kinds, berries (a berry plants its bush), and cuttings by
  // name and giver, exactly as the garden sheet's chooser reads.
  function sendWildPick(p) {
    if (p.ws.readyState !== 1) return;
    const cuts = store.stacksLike(p.id, 'cut:')
      .filter((r) => parseCut(r.item))
      .map((r) => ({ key: r.item, name: cutNameOf(r.item), n: r.qty, from: r.gift_from || null }));
    p.ws.send(JSON.stringify({
      t: 'wildpick',
      seeds: { sapling: p.seeds.sapling || 0, garden: p.seeds.garden || 0, flowers: p.seeds.flowers || 0 },
      berries: store.stackCount(p.id, 'berries'),
      acorns: p.pouch || 0, // item 57: golden acorns are plantable
      cuts,
    }));
  }

  // The wild planting deed (item 65): the kind is the one the
  // player PICKED in the chooser — a seed kind, a berry, or a
  // cutting — judged again at the hero's feet, ground, spacing,
  // and measure, exactly as the act-driven deed judged before.
  function wildPlantDeed(p, key, now) {
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    if (wildGroundRefusal(tx, ty) || wildSpacingRefusal(tx, ty)
      || store.countWildPlantings(p.id) >= wildCapFor(p.level)) {
      return sendNote(p, 'The ground will not take a seed here, not now.');
    }
    const cut = parseCut(key);
    if (key !== 'acorn' && !PLANT_FROM[key] && !cut) return;
    let kind, forced = null, golden = false;
    if (key === 'acorn') {
      // Item 57: the golden acorn's wild road — a golden oak for
      // the open country, spent from the pouch, never the bag.
      if (!store.takePouchAcorn(p.id)) return sendNote(p, 'You hold no golden acorn to plant.');
      p.pouch = store.pouchAcorns(p.id);
      kind = 'sapling'; golden = true;
    } else if (cut) {
      const from = store.stackGiftFrom(p.id, key);
      if (!store.takeSeed(p.id, key)) return sendNote(p, 'You hold no such cutting to plant.');
      kind = cut.kind; forced = { v: cut.v, from };
    } else {
      if (!store.takeSeed(p.id, key)) {
        return sendNote(p, `No ${SEED_NOUN[key][1]} in your pouch. ${SEED_WHERE[key]} Nothing grows from nothing.`);
      }
      kind = PLANT_FROM[key];
    }
    p.seeds = store.seedsOf(p.id);
    const row = store.addPlanting(-1, tx, ty, kind, now);
    const home = homeTownAt(tx, ty);
    store.setPlantingGarden(row.id, {
      planterId: p.id, homeTownId: home ? home.id : null,
      growthMs: 0, anchorAt: now, waterUntil: now + cfg.plantWaterMs, lastYieldAt: now,
    });
    if (forced) store.setPlantingVariety(row.id, forced.v, forced.from || null);
    else store.setPlantingVariety(row.id, pickVariety(kind, home ? 'town' + home.id : 'open', row.id));
    if (golden) store.setPlantingGolden(row.id);
    sendInv(p);
    awardStanding(p, 10, now);
    return sendNote(p, golden
      ? `Planted in the wild country${home ? ' of ' + home.name : ''} — a golden oak, a landmark that stays. While it is tended and watered, it will hold a little light against the dark.`
      : `Planted in the wild country${home ? ' of ' + home.name : ''}. While it is tended and watered, it will hold a little light against the dark.`);
  }

  // The garden's order, computed from where things stand: a tree
  // with a free square beside it somewhere grows GREAT; a garden
  // row with flowers beside it is BRIGHTENED. Shown, never scored —
  // the flags ride the state feed, and the yield keeps the rest.
  function gardenOrder(all) {
    const at = new Map(all.map((pl) => [pl.x + ',' + pl.y, pl]));
    const out = new Map();
    for (const pl of all) {
      let n = 0, bright = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const q = at.get((pl.x + dx) + ',' + (pl.y + dy));
        if (q) { n++; if (pl.type === 'garden' && q.type === 'flowers') bright = true; }
      }
      out.set(pl.id, { great: pl.type === 'sapling' && n < 8, bright });
    }
    return out;
  }

  // One square, watered by hand: a deep drink. The account of
  // growth is settled first (it grew while the last drink lasted),
  // then the can pours a full span from now — deepened by the
  // waterer's own gift for it (the water boons). Watering another's
  // planting, plot or wild, is the kindness the Vale remembers;
  // watering your own is just tending.
  function waterPlanting(p, planting, now) {
    settlePlanting(planting, now);
    const span = Math.round(cfg.waterSpanMs * (1 + (p.fx && p.fx.water ? p.fx.water : 0)));
    store.drinkPlanting(planting.id, planting.growth_ms, now, now + span, now);
    planting.water_until = now + span;
    let own;
    if (planting.plot_id >= 0) {
      const hs = store.homesteadByPlot(planting.plot_id);
      own = !!hs && hs.owner_id === p.id;
    } else {
      own = planting.planter_id === p.id;
    }
    if (!own) {
      awardStanding(p, 8, now);
      // Item 48, stage C: care made visible — the owner hears
      // who tended their garden while they were away (a signed
      // trace, delivered on their next entering or garden
      // opening; one unshown trace per planting, so a kind
      // neighbor watering twice leaves one word, not two).
      const ownerId = planting.plot_id >= 0
        ? (store.homesteadByPlot(planting.plot_id) || {}).owner_id
        : planting.planter_id;
      if (ownerId && ownerId !== p.id) {
        store.addCareNote(ownerId, planting.id, p.name, plantingDisplay(planting), now);
      }
      return sendNote(p, planting.plot_id >= 0
        ? 'You water a neighbor’s planting. A small kindness, remembered.'
        : 'You water a wild planting. A small kindness, remembered — its light will hold the longer for it.');
    }
    return sendNote(p, planting.plot_id >= 0
      ? 'Watered deep. It will grow the faster for it.'
      : 'Watered deep. Its light will hold while the drink lasts.');
  }

  // The whole garden at once, from the panel: every plant on your
  // own plot drinks — a shorter drink than a hand-watered square's,
  // and never cutting short a drink already deeper. Standing on
  // your plot is the asking.
  function waterWholeGarden(p, now) {
    const plotId = plotIdAt(Math.floor(p.x), Math.floor(p.y));
    const hs = plotId >= 0 ? store.homesteadByPlot(plotId) : null;
    if (!hs || hs.owner_id !== p.id) return sendNote(p, 'Stand on your own plot to water the whole garden.');
    const rows = store.plantingsByPlot(plotId);
    if (!rows.length) return sendNote(p, 'Nothing is planted here yet — the garden is bare soil.');
    for (const pl of rows) {
      settlePlanting(pl, now);
      const until = Math.max(pl.water_until || 0, now + cfg.waterAllSpanMs);
      store.drinkPlanting(pl.id, pl.growth_ms, now, until, now);
      pl.water_until = until;
    }
    return sendNote(p, 'You water the whole garden — every plant drinks.');
  }

  // Release: the planter gives a wild planting back to the wild.
  // Release (item 35, Daniel, Jan 1, 2027 — his ruling overrules
  // the old meaning): the planting is GONE — out of the ground,
  // out of the render and the minimap, out of its planter's
  // measure, out of the dark's lamp-list. "Stop tending it but
  // leave it growing" is not what the word means anymore. The
  // deed is two-hearted, like clearing a plot square: the first
  // Use arms it (and the prompt says so), the second lets go.
  function releaseDeed(p, now) {
    const planting = store.plantingAt(Math.floor(p.x), Math.floor(p.y));
    if (!planting || planting.plot_id >= 0 || planting.planter_id !== p.id) {
      return sendNote(p, 'Stand on one of your own wild plantings to release it.');
    }
    if (planting.golden) return sendNote(p, 'A golden oak is a landmark — it stays. No hand releases it.');
    if (!(p.releaseArm && p.releaseArm.id === planting.id && now < p.releaseArm.until)) {
      p.releaseArm = { id: planting.id, until: now + 6000 };
      return sendNote(p, 'Your wild ' + (plantingDisplay(planting)) + ' will be gone for good — Use again to let it go.');
    }
    p.releaseArm = null;
    store.removePlanting(planting.id);
    return sendNote(p, 'Released. Your ' + (plantingDisplay(planting)) + ' is gone — the ground is as it was, and your measure has room again.');
  }

  // Fruitfulness for giving: a grown plant that is THRIVING —
  // watered, in its season — yields produce on its timer, into its
  // keeper's pouch, whether or not the keeper is in the world to
  // see it fall. Garden rows give baskets of berries (double from a
  // brightened row) — though about one yield in three comes up a
  // bundle of herbs instead — flowers give cut blooms, with a piece
  // of honeycomb about one yield in five, and a tree lets fall
  // a golden acorn now and then — oftener when it stands great,
  // with elbow room. Produce rides the pouch and the chest like
  // seeds do: it exists to be given.
  function yieldTick(now) {
    const all = store.allPlantings();
    if (!all.length) return;
    const order = gardenOrder(all);
    const ownerOfPlot = new Map(store.allHomesteads().map((h) => [h.plot_id, h.owner_id]));
    for (const pl of all) {
      if (pl.plot_id < 0) continue; // wild plantings are lamps, not orchards
      if (stageOf(pl, now) < 2) continue;
      if (!isWatered(pl, now)) continue; // only a thriving plant yields
      if (now - (pl.last_yield_at || 0) < cfg.produceMs) continue;
      store.yieldPlanting(pl.id, now);
      const ownerId = ownerOfPlot.get(pl.plot_id);
      if (ownerId == null) continue;
      const ord = order.get(pl.id) || {};
      let item = null, n = 0;
      if (pl.type === 'garden') {
        if (Math.random() < 1 / 3) { item = 'herbs'; n = 1; }
        else { item = 'berries'; n = ord.bright ? 2 : 1; }
      }
      else if (pl.type === 'flowers') {
        if (Math.random() < 0.2) { item = 'honeycomb'; n = 1; }
        else { item = 'blooms'; n = 1; }
      }
      else if (pl.type === 'sapling' && Math.random() < (ord.great ? 0.8 : 0.3)) { item = 'acorn'; n = 1; }
      if (!item) continue;
      const p = players.get(ownerId);
      if (item === 'acorn') {
        const row = store.gatherAcorn(ownerId);
        if (p) p.pouch = row.acorn_pouch ?? row.acorns;
      } else {
        store.addSeed(ownerId, item, n);
        if (p) p.seeds = store.seedsOf(ownerId);
      }
      if (p) {
        sendInv(p);
        sendNote(p, item === 'acorn'
          ? 'A golden acorn has fallen from your tree — ripe for the giving.'
          : item === 'berries'
            ? `Your blueberry bush has yielded ${n > 1 ? 'two baskets' : 'a basket'} of berries — fruit for giving.`
            : item === 'herbs'
              ? 'Your blueberry bush has yielded a bundle of herbs — a cook’s and a healer’s gift.'
              : item === 'honeycomb'
                ? 'Your flowers have yielded a piece of honeycomb — the bees pay their rent.'
                : 'Your flowers have yielded cut blooms — beauty for giving.');
      }
    }
  }

  // The barn's plaque still names its builders — the raising is
  // retired, but what the Vale built together is not forgotten.
  let plaqueCache = { at: 0, names: [] };
  function barnNote() {
    const now = Date.now();
    if (now - plaqueCache.at > 2000) {
      plaqueCache = { at: now, names: store.contributors(project.id).map((c) => c.name).slice(0, 12) };
    }
    const who = plaqueCache.names.length ? ` The plaque by the door names its builders: ${plaqueCache.names.join(', ')}.` : '';
    return project.done_at
      ? 'The harvest barn stands complete — raised bundle by bundle, back when the Vale was the whole world.' + who
      : 'The barn site. The raising was set aside when the Vale’s heart moved to the chest on the green.' + who;
  }

  function currentAction(p, now) {
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    if (boardNear(p)) return { kind: 'board', label: 'Read the notice board' };
    const town = chestNear(p);
    if (town) return { kind: 'chest', label: `Open ${town.name}’s community chest`, town };
    const nb = notableNear(p);
    if (nb) return { kind: 'notable', label: `Read the plaque — ${nb.name}`, notable: nb };
    // The Stone of the Promise: reading is all it offers. No cache,
    // no claim, no count — the promise is not a mechanic.
    if (distToTile(p, STONE_POS.x, STONE_POS.y) <= 1.9) return { kind: 'stone', label: 'Read the Stone of the Promise' };
    // A fallen bundle underfoot: its owner's to gather up, and
    // no one else's (item 55, Daniel, Jan 1, 2027 — "we want
    // giving not stealing"). Another hero standing at it sees
    // whose it is and that it is not theirs to take; the bundle
    // waits for its owner however long that takes.
    const fb = store.bundleAt(tx, ty);
    if (fb) {
      if (fb.owner_id === p.id) return { kind: 'bundle', bundle: fb, label: 'Gather up your fallen bundle' };
      return {
        kind: 'note', label: `${fb.owner_name}’s fallen bundle`,
        note: `${fb.owner_name}’s fallen bundle — it waits for its owner, and no other hand may gather it. The Vale gives; it does not take.`,
      };
    }
    // Item 64: the orchard's ripe fruit is a deed now, not a
    // silent gift for standing near (the old tickOrchard simply
    // dropped a golden acorn into the pouch of whoever lingered —
    // fruit you could see but never take, which is exactly the
    // promise-without-a-handle Daniel named). A ripe tree within
    // reach offers its gather, and the gather empties it.
    for (const t of orchardTiles) {
      if ((ripeAt.get(LK(t.x, t.y)) ?? Infinity) > now) continue;
      const dx = t.x + 0.5 - p.x, dy = t.y + 0.5 - p.y;
      if (dx * dx + dy * dy <= 1.7 * 1.7) return { kind: 'orchard', label: 'Gather the orchard fruit — this tree' };
    }
    const fn = forageNodeNear(p, now);
    if (fn) return { kind: 'forage', label: FORAGE[fn.type].verb, node: fn };
    const plotId = plotIdAt(tx, ty);
    if (plotId >= 0) return plotAction(p, plotId, tx, ty, now);
    const standing = store.plantingAt(tx, ty);
    if (standing && standing.plot_id < 0) return wildAction(p, standing, now);
    const wildOffer = wildPlantAction(p, tx, ty);
    if (wildOffer) return wildOffer;
    if (nearTileType(p, 'N', 1.8) || nearTileType(p, 'n', 1.8)) {
      return { kind: 'note', label: 'The harvest barn', note: barnNote() };
    }
    if (nearTileType(p, 'M', 1.8)) {
      return { kind: 'note', label: 'The material pile', note: 'Timber and stone, left from the raising. The Vale’s heart is the chest on the green now.' };
    }
    return null;
  }

  // One planting deed, shared by the in-world Use and the
  // full-screen garden view: spend the plantable good, set the
  // plant it grows (PLANT_FROM — a berry grows a berry row), keep
  // its garden state. The caller has already judged the ground.
  function plantOnPlot(p, plotId, x, y, item, now, forced = null) {
    const plantType = PLANT_FROM[item];
    if (!plantType) return;
    if (!(forced && forced.prepaid) && !store.takeSeed(p.id, item)) {
      sendNote(p, `No ${SEED_NOUN[item][1]} in your pouch. ${SEED_WHERE[item]} Nothing grows from nothing.`);
      return 'noted'; // the refusal has spoken for itself
    }
    p.seeds = store.seedsOf(p.id);
    const row = store.addPlanting(plotId, x, y, plantType, now);
    const plot = world.plots.find((pl) => pl.plot_id === plotId);
    store.setPlantingGarden(row.id, {
      planterId: p.id, homeTownId: plot ? plot.town_id : null,
      growthMs: 0, anchorAt: now, waterUntil: now + cfg.plantWaterMs, lastYieldAt: now,
    });
    // Item 48: the ground deals the variety — this town's
    // terroir subset, seeded by the planting itself, unless the
    // seed came as a gift of a named sort (stage B's cuttings
    // carry their variety with them, and their giver's name).
    if (forced && forced.kind === plantType && !forced.golden) {
      store.setPlantingVariety(row.id, forced.v, forced.from || null);
    } else {
      store.setPlantingVariety(row.id, pickVariety(plantType, plot ? 'town' + plot.town_id : 'open', row.id));
    }
    // Item 57: a golden acorn grows a golden oak — the variety
    // is an oak sort like any sapling's, and the golden flag is
    // what makes it a landmark (see the deeds that refuse it).
    if (forced && forced.golden) store.setPlantingGolden(row.id);
    awardStanding(p, 10, now);
    sendNote(p, forced && forced.golden
      ? 'Planted — a golden oak rises here now, a landmark for the whole town. It grows while it has water, and no hand may cut it down.'
      : 'Planted. It grows while it has water — tend it, and it will grow on real days, even while you are gone.');
    return 'ok';
  }

  // -- the full-screen garden view's deeds ------------------------------
  // The view is a window, not a place: every deed it asks for is
  // judged here, at the hero's feet, by the same law as the in-world
  // Use. Planting is the keeper's own work; watering any plot you
  // stand at is the neighborly act; the harvest is the keeper's.
  function openGardenView(p, focus) {
    sendCareNotes(p); // item 48C: the garden sheet is the other place care is reported
    const plotId = plotIdAt(Math.floor(p.x), Math.floor(p.y));
    if (plotId < 0) return sendNote(p, 'Stand on a plot — yours or a neighbor’s — to open its garden.');
    const hs = store.allHomesteads().find((h) => h.plot_id === plotId);
    const plot = world.plots.find((pl) => pl.plot_id === plotId);
    if (!plot) return;
    const now = Date.now();
    const rows = store.plantingsByPlot(plotId);
    const order = gardenOrder(rows);
    const byTile = new Map(rows.map((pl) => [pl.x + ',' + pl.y, pl]));
    const cells = [];
    for (let i = 0; i < PLOT_W * PLOT_H; i++) {
      const x = plot.x + (i % PLOT_W), y = plot.y + Math.floor(i / PLOT_W);
      const pl = byTile.get(x + ',' + y);
      if (!pl) { cells.push(null); continue; }
      const ord = order.get(pl.id) || {};
      const stage = stageOf(pl, now);
      cells.push({
        type: pl.type, stage,
        vari: pl.golden ? 'Golden Oak' : varietyDisplay(pl.type, pl.variety),
        gold: pl.golden ? 1 : 0,
        vp: pl.variety != null && pl.variety >= 0 ? varietyPalIdx(pl.type, pl.variety) : -1,
        vn: pl.variety != null && pl.variety >= 0 ? varietyNameIdx(pl.type, pl.variety) : -1,
        from: pl.gift_from || null,
        wet: (pl.water_until || 0) > now ? 1 : 0,
        // Item 43 (Daniel, Jan 1, 2027): how much drink is LEFT,
        // in hours — the sheet shows the depth of the drink, not
        // just a wet/dry coin flip, so nobody waters blind.
        wleft: Math.max(0, Math.round(((pl.water_until || 0) - now) / 360000) / 10),
        elbow: ord.great ? 1 : 0, bright: ord.bright ? 1 : 0,
        produce: stage >= 2 && now - (pl.last_yield_at || 0) >= cfg.produceMs ? 1 : 0,
      });
    }
    if (p.ws.readyState === 1) {
      p.ws.send(JSON.stringify({
        t: 'garden', plot: plotId, ax: plot.x, ay: plot.y, cells,
        focus: Number.isFinite(focus) ? focus : -1,
        own: !!hs && hs.owner_id === p.id,
        owner: hs ? hs.owner_name : '', home: hs ? (hs.home_name || '') : '',
        // The pouch rides along so the planting chooser can show
        // true counts (square-first planting, Daniel, Dec 31 2026)
        // — read from the store at this moment, never from the
        // runtime snapshot, so the counts can never go stale
        // (item 23, Daniel, Jan 1, 2027). Berries ride too: they
        // are plantable since item 31 (a berry grows a berry row).
        seeds: { ...store.seedsOf(p.id), berries: store.stackCount(p.id, 'berries') },
        // Item 48, stage B: cuttings in the pouch, for the
        // chooser — each names its sort and, when it came as a
        // gift, its giver.
        cuts: store.stacksLike(p.id, 'cut:').map((r) => ({ key: r.item, name: cutNameOf(r.item), n: r.qty, from: r.gift_from || null })),
        // Item 57: golden acorns in the pouch, for the chooser —
        // a golden acorn plants a golden oak.
        acorns: store.pouchAcorns(p.id),
        // The two drinks, in hours, so the sheet can say honestly
        // what a watering would add (item 43): a deep drink by
        // hand REPLACES the square's drink with this span; the
        // whole-garden drink only ever tops a square UP TO this
        // span, never past it.
        wspan: Math.round(cfg.waterSpanMs / 3600000), wallspan: Math.round(cfg.waterAllSpanMs / 3600000),
      }));
    }
  }
  // The garden view speaks in square indexes (0..23, row-major
  // over the plot); the deed is judged at the hero's feet — the
  // square must belong to the very plot they stand on.
  function gardenPlotAtFeet(p, msg) {
    const plotId = plotIdAt(Math.floor(p.x), Math.floor(p.y));
    const i = Math.floor(Number(msg.i));
    if (plotId < 0 || !Number.isFinite(i) || i < 0 || i >= PLOT_W * PLOT_H) return null;
    const plot = world.plots.find((pl) => pl.plot_id === plotId);
    if (!plot) return null;
    return { plotId, x: plot.x + (i % PLOT_W), y: plot.y + Math.floor(i / PLOT_W) };
  }
  function gardenPlant(p, msg, now) {
    const g = gardenPlotAtFeet(p, msg);
    if (!g) return sendNote(p, 'You can only tend the plot beneath your feet.');
    const hs = store.allHomesteads().find((h) => h.plot_id === g.plotId);
    if (!hs || hs.owner_id !== p.id) return sendNote(p, 'Planting is the keeper’s own work — this plot is not yours to plant.');
    if (store.plantingAt(g.x, g.y)) return sendNote(p, 'Something already grows in that square.');
    if (store.countPlantings(g.plotId) >= MAX_PLANTS_PER_PLOT) return sendNote(p, 'This garden is full — every one of its twenty squares is growing.');
    if (msg.seed === 'acorn') {
      // Item 57: the golden acorn's road — plant it, and a
      // golden oak grows. The pouch is spent, never the seed bag.
      if (!store.takePouchAcorn(p.id)) return sendNote(p, 'You hold no golden acorn to plant.');
      p.pouch = store.pouchAcorns(p.id);
      return plantOnPlot(p, g.plotId, g.x, g.y, 'sapling', now, { kind: 'sapling', golden: true, prepaid: true });
    }
    const cut = parseCut(msg.seed);
    if (!PLANT_FROM[msg.seed] && !cut) return;
    if (cut) {
      // A cutting: spend the stack, keep the giver's name for
      // the planting, and plant the sort it carries — the one
      // road by which a sort crosses to soil that lacks it.
      const from = store.stackGiftFrom(p.id, msg.seed);
      if (!store.takeSeed(p.id, msg.seed)) return sendNote(p, 'You hold no such cutting to plant.');
      return plantOnPlot(p, g.plotId, g.x, g.y, cut.kind, now, { kind: cut.kind, v: cut.v, from, prepaid: true });
    }
    // A deed refused must say so (item 34): holding none of the
    // picked kind is the one refusal plantOnPlot itself is silent on.
    if (!plantOnPlot(p, g.plotId, g.x, g.y, msg.seed, now)) {
      return sendNote(p, `You hold no ${SEED_NEED[msg.seed] || 'seed of that kind'} to plant.`);
    }
  }
  // Clearing a square of his own plot (item 27, Daniel, Jan 1,
  // 2027): the plant is dug up and gone, and the seed goes with
  // it — the garden view's button says exactly that on its face,
  // and this deed keeps the promise. His own plot only; a wild
  // planting is released, never cleared, and a neighbor's square
  // is a neighbor's.
  function gardenClear(p, msg, now) {
    const g = gardenPlotAtFeet(p, msg);
    if (!g) return sendNote(p, 'You can only tend the plot beneath your feet.');
    const hs = store.allHomesteads().find((h) => h.plot_id === g.plotId);
    if (!hs || hs.owner_id !== p.id) return sendNote(p, 'Clearing is the keeper’s own work — this plot is not yours.');
    const planting = store.plantingAt(g.x, g.y);
    if (!planting || planting.plot_id !== g.plotId) return sendNote(p, 'That square is already open earth.');
    if (planting.golden) return sendNote(p, 'A golden oak is a landmark, not a crop — it was planted to be seen by the whole town, and it stays.');
    // Item 71: the cutting moved here from the old final
    // harvest — clearing a GROWN plant of a named sort leaves
    // its cutting, seed-saving at the one deliberate removal.
    const grown = stageOf(planting, now) >= 2;
    const variety = planting.variety;
    store.removePlanting(planting.id);
    let cutClause = '';
    if (grown && variety != null && VARIETY[planting.type]) {
      const item = cutItem(planting.type, variety);
      store.addStack(p.id, item, 1);
      store.setStackGiftFrom(p.id, item, null); // my own cutting — no giver to name
      cutClause = ` It leaves you a ${cutName(planting.type, variety)} — plant it, or leave it in the chest for a friend.`;
      sendInv(p);
    }
    return sendNote(p, 'Cleared. The square is open earth again — the seed went with the plant, as the button promised.' + cutClause);
  }
  function gardenWater(p, msg, now) {
    const g = gardenPlotAtFeet(p, msg);
    if (!g) return sendNote(p, 'Stand on the plot to water its rows.');
    const planting = store.plantingAt(g.x, g.y);
    if (!planting || planting.plot_id !== g.plotId) return sendNote(p, 'There is nothing of this garden in that square.');
    return waterPlanting(p, planting, now);
  }
  function gardenHarvest(p, msg, now) {
    const g = gardenPlotAtFeet(p, msg);
    if (!g) return sendNote(p, 'Stand on the plot to gather its rows.');
    const hs = store.allHomesteads().find((h) => h.plot_id === g.plotId);
    if (!hs || hs.owner_id !== p.id) return sendNote(p, 'The harvest is the keeper’s own.');
    const planting = store.plantingAt(g.x, g.y);
    if (!planting || planting.plot_id !== g.plotId) return sendNote(p, 'There is nothing of this garden in that square.');
    // Item 71: even a golden oak may be GATHERED from — its
    // fruit is produce like any tree's. What no hand may do is
    // take the landmark out of the ground (Clear still refuses).
    return harvest(p, planting, now);
  }

  function doAct(p, now) {
    if (now < p.actCdUntil) return;
    p.actCdUntil = now + 250;
    const a = currentAction(p, now);
    if (!a) return sendNote(p, 'Nothing asks for your hands here. Plots, the board, and the chest answer to Use.');
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    switch (a.kind) {
      case 'board': return sendBoard(p);
      case 'chest': return sendChest(p, a.town);
      case 'notable': return readNotable(p, a.notable, now);
      case 'stone': return sendNote(p, STONE_TEXT);
      case 'treefruit': {
        // Item 64: shake down a wild tree's acorns — judged again
        // at the deed. Two acorns for the pouch (the tree's own
        // fruit: plantable, giftable), and the golden chance the
        // yield table has always kept (a great tree — grown with
        // elbow room — is the generous one). Then the boughs are
        // bare FOR THIS HERO until the tree fruits again.
        const planting = store.plantingAt(tx, ty);
        if (!planting || planting.plot_id >= 0 || !treeFruitReadyFor(p, planting, now)) return;
        restTreeFor(p, planting, now);
        p.seeds.sapling = store.addSeed(p.id, 'sapling', 2);
        const ord = (gardenOrder(store.allPlantings()).get(planting.id) || {});
        let golden = false;
        if (Math.random() < (ord.great ? 0.8 : 0.3)) {
          const rowA = store.gatherAcorn(p.id);
          p.pouch = rowA.acorn_pouch ?? rowA.acorns;
          golden = true;
        }
        sendInv(p);
        awardStanding(p, 3, now);
        return sendNote(p, `You shake the ${plantingDisplay(planting)} — two acorns tumble down${golden ? ', and a golden one among them' : ''}. The boughs are bare now, until it fruits again.`);
      }
      case 'orchard': {
        // Item 64: the orchard gather, as a deed (see currentAction).
        for (const t of orchardTiles) {
          const key = LK(t.x, t.y);
          if ((ripeAt.get(key) ?? Infinity) > now) continue;
          const dx = t.x + 0.5 - p.x, dy = t.y + 0.5 - p.y;
          if (dx * dx + dy * dy > 1.7 * 1.7) continue;
          ripeAt.set(key, now + cfg.ripenMs);
          const row = store.gatherAcorn(p.id);
          p.pouch = row.acorn_pouch ?? row.acorns;
          sendInv(p);
          awardStanding(p, 3, now);
          return sendNote(p, 'A golden acorn, gathered from the orchard tree. The tree is bare now, and will fruit again in its season.');
        }
        return;
      }
      case 'forage': {
        const node = a.node;
        if (!node || !forageReadyFor(p, node.x, node.y, now)) return;
        const n = 1 + (Math.random() < 0.35 * CLASSES[p.cls].luck ? 1 : 0);
        // The gather rests the source for THIS hero only; the next
        // hero finds it heavy still.
        const rk = LK(node.x, node.y);
        let rest = forageRest.get(rk);
        if (!rest) { rest = new Map(); forageRest.set(rk, rest); }
        rest.set(p.id, now + cfg.forageRegrowMs[node.type]);
        if (node.type === 'arrow') {
          // Shafts come in small bundles from a young stand.
          p.arrows = store.addStack(p.id, 'arrow', n * 3);
          awardStanding(p, 3, now);
          return sendNote(p, `You cut ${n * 3} straight arrow-shafts from the coppice.`);
        }
        p.seeds[node.type] = store.addSeed(p.id, node.type, n);
        if (node.type === 'berries') sendInv(p); // fruit rides the pack's produce, not the seed pouch — refresh it now
        awardStanding(p, 3, now);
        return sendNote(p, `You gather ${n} ${SEED_NOUN[node.type][n > 1 ? 1 : 0]} from the ${FORAGE[node.type].label}.`);
      }
      case 'claim': {
        const plotId = plotIdAt(tx, ty);
        store.claimPlot(plotId, p.id);
        p.plotId = plotId;
        return sendNote(p, 'This plot is yours. Tend it with Use — the garden view names your home and plants your squares; it grows while you are away.');
      }
      case 'openplot': case 'openplant': {
        // Use on a plot square opens the garden view ON that
        // square (item 27): the choosing happens there, by hand.
        return openGardenView(p, a.focus);
      }
      case 'release': {
        return releaseDeed(p, now);
      }
      case 'plant': {
        return plantOnPlot(p, plotIdAt(tx, ty), tx, ty, p.seed, now);
      }
      case 'bundle': {
        const b = store.bundleAt(tx, ty);
        if (!b) return;
        // The ownership law, enforced at the deed and not only at
        // the offer (item 55): a bundle belongs to the hero who
        // fell, and only they may gather it.
        if (b.owner_id !== p.id) return sendNote(p, `That bundle is ${b.owner_name}’s — it waits for its owner. The Vale gives; it does not take.`);
        const c = b.contents || {};
        for (const t of ['sapling', 'garden', 'flowers']) if (c[t] > 0) store.addSeed(p.id, t, c[t]);
        if (c.berries > 0) store.addStack(p.id, 'berries', c.berries);
        if (c.blooms > 0) store.addStack(p.id, 'blooms', c.blooms);
        if (c.herbs > 0) store.addStack(p.id, 'herbs', c.herbs);
        if (c.honeycomb > 0) store.addStack(p.id, 'honeycomb', c.honeycomb);
        if (c.cuts) for (const [item, n] of Object.entries(c.cuts)) {
          if (n > 0 && parseCut(item)) { store.addStack(p.id, item, n); store.setStackGiftFrom(p.id, item, (c.cutFrom || {})[item] || null); }
        }
        if (c.acorns > 0) p.pouch = store.addPouchAcorns(p.id, c.acorns);
        p.seeds = store.seedsOf(p.id);
        store.removeBundle(b.id);
        rebuildObjects();
        broadcastObjects();
        sendInv(p);
        return sendNote(p, 'You gather up your bundle — everything you carried is back in your pouch.');
      }
      case 'wildpick': case 'wildplant': {
        // Item 65: Use on open ground opens the chooser; the deed
        // itself arrives as its own message (below) carrying the
        // kind the player picked.
        return sendWildPick(p);
      }
      case 'harvest': {
        const planting = store.plantingAt(tx, ty);
        if (planting) return harvest(p, planting, now);
        return;
      }
      case 'water': {
        const planting = store.plantingAt(tx, ty);
        if (!planting) return;
        return waterPlanting(p, planting, now);
      }
      default: return sendNote(p, a.note || 'Nothing asks for your hands here.');
    }
  }

  function harvest(p, planting, now) {
    // Item 71 (Daniel, Jan 1, 2027): harvest gathers the
    // PRODUCE — acorns, berries, honeycomb, blooms — and the
    // plant STANDS, bearing again on its rhythm (cfg.produceMs),
    // the same yield table the season's own tick gathers by.
    // The old final harvest (flat golden acorns, standing, the
    // plant uprooted, a cutting left behind) is abolished: the
    // only doors out of the ground are Clear on your own plot
    // and Release in the wild, which say so on their faces —
    // and Clear now leaves the cutting (see gardenClear).
    if (stageOf(planting, now) < 2) return sendNote(p, 'It is not grown yet.');
    if (!isWatered(planting, now)) return sendNote(p, 'It is dry just now — a thirsty plant bears nothing. Water it, and it will bear.');
    if (now - (planting.last_yield_at || 0) < cfg.produceMs) return sendNote(p, 'Nothing to gather yet — it is still bearing. What it holds comes in its season.');
    store.yieldPlanting(planting.id, now);
    const ord = (gardenOrder(store.allPlantings()).get(planting.id) || {});
    const nm = plantingDisplay(planting);
    if (planting.type === 'sapling') {
      p.seeds.sapling = store.addSeed(p.id, 'sapling', 2);
      let golden = false;
      if (Math.random() < (ord.great ? 0.8 : 0.3)) {
        const row = store.gatherAcorn(p.id);
        p.pouch = row.acorn_pouch ?? row.acorns;
        golden = true;
      }
      sendInv(p);
      return sendNote(p, `You gather from your ${nm} — two acorns${golden ? ', and a golden one among them' : ''}. The tree stands, and will bear again.`);
    }
    let item, n, what;
    if (planting.type === 'flowers') {
      if (Math.random() < 0.2) { item = 'honeycomb'; n = 1; what = 'a piece of honeycomb'; }
      else { item = 'blooms'; n = 1; what = 'cut blooms'; }
    } else if (Math.random() < 1 / 3) { item = 'herbs'; n = 1; what = 'a bundle of herbs'; }
    else { item = 'berries'; n = ord.bright ? 2 : 1; what = n > 1 ? 'two baskets of berries' : 'a basket of berries'; }
    store.addSeed(p.id, item, n);
    p.seeds = store.seedsOf(p.id);
    sendInv(p);
    return sendNote(p, `You gather ${what} from your ${nm}. The plant stands, and will bear again.`);
  }

  // -- the community chest -----------------------------------------------------
  // The gift economy is the economy: what a town grows beyond its own
  // need goes in the chest on its green, for whoever needs it. Giving
  // earns a whisper of standing (daily-capped); taking earns nothing
  // and can never exceed what the chest actually holds.
  const CHEST_ITEMS = ['sapling', 'garden', 'flowers', 'acorn', 'berries', 'blooms', 'herbs', 'honeycomb'];
  const itemNoun = (item, n) => (item.startsWith('cut:')
    ? cutNameOf(item) + (n === 1 ? '' : 's')
    : item === 'acorn'
    ? (n === 1 ? 'golden acorn' : 'golden acorns')
    : item === 'berries'
      ? (n === 1 ? 'basket of berries' : 'baskets of berries')
      : item === 'blooms'
        ? 'cut blooms'
        : item === 'herbs'
          ? (n === 1 ? 'herb bundle' : 'herb bundles')
          : item === 'honeycomb'
            ? 'honeycomb'
            : SEED_NOUN[item][n === 1 ? 0 : 1]);

  const gearWire = (g) => {
    const isW = !!WEAPON_BY_ID[g.def];
    const def = isW ? WEAPON_BY_ID[g.def] : ARMOR_BY_ID[g.def];
    return [g.id, isW ? 0 : 1, def ? def.idx : -1];
  };
  const gearNoun = (defId) => {
    const def = WEAPON_BY_ID[defId] || ARMOR_BY_ID[defId];
    return def ? def.name : defId;
  };

  function sendChest(p, town) {
    if (!town || p.ws.readyState !== 1) return;
    const ledger = store.chestLedgerRecent(town.id, 8).map((e) => {
      if (e.item === 'tending') return `${e.qty} overflow poured into the Tending — given by ${e.player_name}`;
      const plain = CHEST_ITEMS.includes(e.item) || !!parseCut(e.item);
      const noun = plain ? itemNoun(e.item, e.qty) : `the ${gearNoun(e.item)}`;
      return `${plain ? `${e.qty} ` : ''}${noun} — ${e.kind === 'gave' ? 'given by' : 'taken by'} ${e.player_name}`;
    });
    p.ws.send(JSON.stringify({
      t: 'chest', town: town.name, tending: town.tending || 0, overflow: p.overflow || 0, items: store.chestContents(town.id),
      pouch: {
        ...store.seedsOf(p.id), acorn: p.pouch,
        berries: store.stackCount(p.id, 'berries'), blooms: store.stackCount(p.id, 'blooms'),
        herbs: store.stackCount(p.id, 'herbs'), honeycomb: store.stackCount(p.id, 'honeycomb'),
      }, ledger,
      gear: store.chestGear(town.id).map(gearWire),
      myGear: store.gearOf(p.id).map(gearWire),
      // Item 48, stage B: the cuttings resting here, and mine.
      cuts: (() => {
        const byItem = new Map();
        for (const r of store.chestCuttings(town.id)) byItem.set(r.item, { item: r.item, name: cutNameOf(r.item), chest: r.qty, mine: 0, from: null });
        for (const r of store.stacksLike(p.id, 'cut:')) {
          const row = byItem.get(r.item) || { item: r.item, name: cutNameOf(r.item), chest: 0, mine: 0, from: null };
          row.mine = r.qty; row.from = r.gift_from || null;
          byItem.set(r.item, row);
        }
        return [...byItem.values()];
      })(),
    }));
  }

  // The Tending's one verb: an elder pours ALL the overflow they
  // carry into the town whose chest they stand at. The town's
  // total grows; the gift enters the ledger like any other; the
  // giver's renown grows a little (one per ten poured — standing,
  // never power: renown buys nothing but itself). When the pour
  // crosses a threshold the town dresses for it at once, and the
  // whole world hears. There is no hero-to-hero pour, by design:
  // what overflows, tends the place — it isn't currency.
  function tendPour(p, now) {
    const town = chestNear(p);
    if (!town) return sendNote(p, 'The Tending is poured at a town’s chest, on its green.');
    const amount = p.overflow || 0;
    if (amount <= 0) return sendNote(p, 'You carry no overflow yet. Overflow is what an elder earns past the ladder’s top — pour it here when you do.');
    const before = town.tending || 0;
    p.overflow = 0;
    town.tending = before + amount;
    store.addTending(town.id, amount);
    store.chestLedgerAdd(town.id, p.id, p.name, 'tending', amount, 'gave', now);
    p.renown += Math.max(1, Math.round(amount / 10));
    persist(p);
    const crossed = TENDING_TIERS.filter((t) => before < t.at && town.tending >= t.at);
    if (crossed.length) {
      applyFlourishes(town);
      rebuildObjects();
      rebuildPermLight();
      for (const q of players.values()) {
        if (q.ws.readyState !== 1) continue;
        q.ws.send(JSON.stringify({ t: 'map', map: terrain.str, mw: world.w, mh: world.h }));
        q.ws.send(JSON.stringify({ t: 'obj', obj: objList }));
        sendNote(q, `${town.name} flourishes: ${crossed.map((t) => t.name).join(' · ')} — the gift of its elders’ tending.`);
      }
    }
    sendNote(p, `You pour ${amount} overflow into ${town.name}’s Tending — the town holds ${town.tending} now. What overflows, tends the place.`);
    sendChest(p, town);
  }

  // The chest's standing whisper, shared by seed gifts and gear gifts
  // alike: a little per gift, capped per day, so giving is a habit and
  // never a farm.
  function chestStanding(p) {
    const day = new Date().toISOString().slice(0, 10);
    const earned = store.chestStandingToday(p.id, day);
    if (earned < CHEST_STANDING_CAP) {
      const n = Math.min(CHEST_STANDING_PER, CHEST_STANDING_CAP - earned);
      store.addChestStanding(p.id, day, n);
      awardStanding(p, n, Date.now());
    }
  }

  function chestGive(p, item) {
    const town = chestNear(p);
    if (!town) return sendNote(p, 'The community chest stands on the green.');
    if (!CHEST_ITEMS.includes(item) && !parseCut(item)) return;
    if (item === 'acorn') {
      if (!store.takePouchAcorn(p.id)) return sendNote(p, 'No golden acorns in your pouch to give.');
      p.pouch = store.pouchAcorns(p.id);
    } else {
      if (!store.takeSeed(p.id, item)) return sendNote(p, `No ${itemNoun(item, 2)} in your pouch to give.`);
      p.seeds = store.seedsOf(p.id);
    }
    store.chestGive(town.id, item, 1);
    store.chestLedgerAdd(town.id, p.id, p.name, item, 1, 'gave', Date.now());
    chestStanding(p);
    sendNote(p, `You leave ${itemNoun(item, 1)} in ${town.name}’s chest, for whoever needs it.`);
    sendInv(p); // the pack must tell the truth at once — produce lives only in the inv feed (the gear path already refreshes; seeds rode the state feed and hid the gap)
    sendChest(p, town);
  }

  function chestTake(p, item) {
    const town = chestNear(p);
    if (!town) return sendNote(p, 'The community chest stands on the green.');
    if (!CHEST_ITEMS.includes(item) && !parseCut(item)) return;
    if (!store.chestTake(town.id, item)) return sendNote(p, `The chest holds no ${itemNoun(item, 2)} just now.`);
    if (item === 'acorn') {
      store.givePouchAcorn(p.id);
      p.pouch = store.pouchAcorns(p.id);
    } else {
      store.addSeed(p.id, item, 1);
      p.seeds = store.seedsOf(p.id);
      // A cutting taken from the chest remembers its giver —
      // the ledger's latest hand that left one here — so the
      // garden it grows in can say who was generous. Taking back
      // your own cutting clears the name: it is yours again.
      if (parseCut(item)) {
        const giver = store.lastGiverOf(town.id, item);
        store.setStackGiftFrom(p.id, item, giver && giver !== p.name ? giver : null);
      }
    }
    store.chestLedgerAdd(town.id, p.id, p.name, item, 1, 'took', Date.now());
    sendNote(p, `You take ${itemNoun(item, 1)} from ${town.name}’s chest. Take what you need; leave what you can.`);
    sendInv(p); // as in chestGive: the pack refreshes with the deed, not at some later push
    sendChest(p, town);
  }

  // Gear and the chest — the one exception, stated plainly (Daniel,
  // Dec 31, 2026): weapons and armor are EARNED, never traded, and
  // universal gear never enters the chest. The exception is the
  // class EXCLUSIVES: a marked treasure of a calling may be given
  // through the chest, so that the hero who finds what they cannot
  // bear can pass it to the hands it was made for. Taking is always
  // lawful — anything resting in a chest may be taken up into a
  // pack; bearing it is judged at equip, in the pack.
  function chestGiveGear(p, id) {
    const town = chestNear(p);
    if (!town) return sendNote(p, 'The community chest stands on the green.');
    const g = store.getGear(Number(id));
    if (!g || g.owner_id !== p.id) return;
    const def = WEAPON_BY_ID[g.def] || ARMOR_BY_ID[g.def];
    if (!def) return;
    if (!def.only) {
      return sendNote(p, `The ${def.name} cannot be given here. Gear is earned, never traded — only a calling’s own marked treasures may ride the chest as gifts.`);
    }
    store.moveGearToTown(g.id, town.id);
    if (p.wItem && p.wItem.id === g.id) { p.wItem = null; p.wDef = FISTS; store.setEquipped(p.id, 'weapon', null); }
    if (p.aItem && p.aItem.id === g.id) { p.aItem = null; p.aDef = NO_ARMOR; store.setEquipped(p.id, 'armor', null); }
    store.chestLedgerAdd(town.id, p.id, p.name, g.def, 1, 'gave', Date.now());
    chestStanding(p);
    sendNote(p, `You leave the ${def.name} in ${town.name}’s chest, for whoever needs it.`);
    sendInv(p);
    sendChest(p, town);
  }

  function chestTakeGear(p, id) {
    const town = chestNear(p);
    if (!town) return sendNote(p, 'The community chest stands on the green.');
    const g = store.getGear(Number(id));
    if (!g || g.town_id !== town.id) return sendNote(p, 'That is no longer in the chest.');
    store.moveGearToPlayer(g.id, p.id);
    const def = WEAPON_BY_ID[g.def] || ARMOR_BY_ID[g.def];
    store.chestLedgerAdd(town.id, p.id, p.name, g.def, 1, 'took', Date.now());
    sendNote(p, `You take the ${def ? def.name : 'gear'} from ${town.name}’s chest. Take what you need; leave what you can.`);
    sendInv(p);
    sendChest(p, town);
  }

  // -- notables ------------------------------------------------------------------
  // A tower, a ruin, a sunken chapel in the wilds: a name, a plaque,
  // and a small cache left for whoever finds the place — once per
  // soul. The place itself is permanent; only the cache is spent.
  function readNotable(p, nb, now) {
    if (!nb) return;
    const def = NOTABLE_DEFS.find((d) => d.name === nb.name) || NOTABLE_DEFS[0];
    if (store.hasClaimedNotable(nb.id, p.id)) {
      return sendNote(p, `${nb.name}. ${def.plaque} The loose stone at its base is empty now — you have been here before.`);
    }
    store.claimNotable(nb.id, p.id);
    const type = PLANT_TYPES[Math.floor(Math.random() * PLANT_TYPES.length)];
    store.addSeed(p.id, type, 2);
    p.seeds = store.seedsOf(p.id);
    const row = store.gatherAcorn(p.id);
    p.pouch = row.acorn_pouch ?? row.acorns;
    // A cache is a find, not a wage: sometimes a piece of gear wrapped
    // in oiled cloth, sometimes a quiver's worth of arrows — and the
    // keen-eyed (cache boons) find fuller caches.
    const cacheMult = 1 + (p.fx && p.fx.cache ? p.fx.cache : 0);
    let found = '';
    if (Math.random() < 0.35 * cacheMult) {
      // A cache is one of the world's finest places: now and then
      // what sleeps in the oiled cloth is a calling's marked treasure.
      // And a hero with no way to shoot yet is GUARANTEED the road
      // (item 63, Daniel, Jan 1, 2027): the Dec 31, 2026 "kinder
      // shelf" — half of a bowless hero's cache gear drawn ranged —
      // still left the first bow a lottery (about one cache in five
      // yielded one; a hero could open five caches and hold none),
      // and the game's most active player tested it for two days
      // and got zero. Now: while a hero holds no ranged weapon at
      // all, the first cache gear they open IS a ranged weapon,
      // outright — the gear roll itself (35%) is the only luck
      // left, and it is the same luck every cache asks of everyone.
      // Once they can shoot, caches return to the common table.
      const hasRanged = store.gearOf(p.id).some((g) => { const d = WEAPON_BY_ID[g.def]; return d && d.ranged; });
      const defId = !hasRanged
        ? CACHE_RANGED[Math.floor(Math.random() * CACHE_RANGED.length)]
        : Math.random() < 0.12
          ? EXCLUSIVE_IDS[Math.floor(Math.random() * EXCLUSIVE_IDS.length)]
          : CACHE_GEAR[Math.floor(Math.random() * CACHE_GEAR.length)];
      store.addGear(defId, { ownerId: p.id });
      sendInv(p);
      const gdef = WEAPON_BY_ID[defId] || ARMOR_BY_ID[defId];
      found = ` And a ${gdef.name}, wrapped in oiled cloth.`;
    } else if (Math.random() < 0.4) {
      const na = 3 + Math.floor(Math.random() * 4);
      p.arrows = store.addStack(p.id, 'arrow', na);
      found = ` And ${na} sound arrows.`;
    }
    // And now and then the keeper of the place tucked a taste of the
    // garden beside the stone: a bundle of herbs, or honeycomb.
    if (Math.random() < 0.3) {
      const it = Math.random() < 0.5 ? 'herbs' : 'honeycomb';
      store.addStack(p.id, it, 1);
      sendInv(p);
      found += it === 'herbs'
        ? ' And a bundle of herbs, tucked beside.'
        : ' And a piece of honeycomb, still sweet.';
    }
    awardStanding(p, 5, now);
    return sendNote(p, `${nb.name}. ${def.plaque} Beneath a loose stone: 2 ${SEED_NOUN[type][1]} and a golden acorn, left for whoever found this place.${found}`);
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
  // The board's other voice: the world's own notices — falls, and
  // whatever else the world itself has to say — kept newest-first,
  // a dozen deep, in world_meta. They are not sponsored and never
  // labeled so; they are the town crier, not the advertiser.
  let worldNotices = [];
  try { const wn = JSON.parse(store.worldMeta('notices') || '[]'); if (Array.isArray(wn)) worldNotices = wn; } catch { worldNotices = []; }
  function addWorldNotice(text) {
    worldNotices.unshift({ text, at: Date.now() });
    worldNotices = worldNotices.slice(0, 12);
    store.setWorldMeta('notices', JSON.stringify(worldNotices));
  }
  // Readership, counted the privacy-shaped way (Daniel, Dec 31,
  // 2026): a sponsored notice earns one impression when a verified
  // hero is actually shown it on the board — deduplicated per hero
  // per notice per day by marks that live ONLY in this memory
  // (gone tomorrow), while the store keeps nothing but the daily
  // aggregate: per notice, per day, a count of heroes shown —
  // and a hero being one device's passkey, it is a count of
  // devices as much as of people; every surface that describes
  // it says so (Daniel, Jan 1, 2027). No record of which heroes
  // saw what exists anywhere.
  const impressionMarks = new Map(); // `${day}:${adId}` -> Set of hero ids, memory only
  let impressionDay = '';
  function countImpressions(p, live) {
    const day = new Date().toISOString().slice(0, 10); // the server's calendar day
    if (day !== impressionDay) { impressionMarks.clear(); impressionDay = day; }
    for (const a of live) {
      const key = day + ':' + a.id;
      let seen = impressionMarks.get(key);
      if (!seen) { seen = new Set(); impressionMarks.set(key, seen); }
      if (!seen.has(p.id)) { seen.add(p.id); store.bumpImpression(a.id, day); }
    }
  }
  const newStatsToken = () => crypto.randomBytes(18).toString('hex');
  function ensureStatsToken(ad) {
    if (ad && ad.status === 'live' && !ad.stats_token) return store.setStatsToken(ad.id, newStatsToken());
    return ad;
  }

  function sendBoard(p) {
    const live = store.liveAds();
    countImpressions(p, live);
    const ads = live.map((a) => ({ text: a.text, by: a.author || a.player_name, date: a.paid_at || a.submitted_at }));
    const news = worldNotices.map((n) => n.text);
    if (p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'board', ads, news, newsCap: 12 }));
  }
  function submitAd(p, text) {
    const reply = (t2) => { if (p.ws.readyState === 1) p.ws.send(JSON.stringify({ t: 'admsg', text: t2 })); };
    const t = cleanText(text);
    if (!t || t.length > 140) return reply('Notices run from a word to 140 characters.');
    if (URL_RE.test(t)) return reply('Notices are words only — no links, ever.');
    if (store.pendingAdCount(p.id) >= 3) return reply('Three of your notices already await the author.');
    store.addAd(p.id, p.name, null, t, Date.now());
    reply('Thank you. Your notice is with the author, who reviews each one by hand. If he approves it, payment is arranged; once it lands, your notice runs on the board for good — one payment, and it stays.');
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
    p.nextPulseAt = Date.now() + cfg.pulseIntervalMs;
    p.pulseDeferredSince = 0;
    // The bridge's anchor advances with the proof: a refresh after
    // this moment bridges to the NEW due time, with a fresh expiry.
    store.touchResume(p.id, p.nextPulseAt, resumeExpiry(p.nextPulseAt));
    savePos(p); // a proven presence is a natural moment to remember the spot
  }

  function firePulse(p, now) {
    const challenge = crypto.randomBytes(32);
    pulses.set(p.id, { challenge, deadline: now + cfg.pulseTimeoutMs });
    p.ws.send(JSON.stringify({ t: 'pulse', pid: p.id, challenge: b64uEncode(challenge) }));
  }

  // Item 46 (Daniel, Jan 1, 2027): the world holds its breath for
  // a renewal. The freeze is a state, not a stop: the tick keeps
  // flowing state (under the notice) but no simulation runs, no
  // message but a pulse answer is heard, every outstanding pulse
  // deadline and every resume bridge stretches by the grace, and
  // every hero's place is written down — so when the deploy
  // replaces this process and the clients reset themselves onto
  // the new one, each hero lands exactly where they stood, owing
  // no proof for the minutes the world was held. The freeze ends
  // with this process; the new world starts unfrozen.
  let updating = false;
  function beginUpdate() {
    if (updating) return;
    updating = true;
    const GRACE_MS = 300_000;
    for (const rec of pulses.values()) rec.deadline += GRACE_MS;
    for (const p of players.values()) {
      p.nextPulseAt += GRACE_MS;
      try { store.touchResume(p.id, p.nextPulseAt, resumeExpiry(p.nextPulseAt)); } catch { /* no bridge to stretch */ }
      savePos(p);
      if (p.ws.readyState === 1) { try { p.ws.send(JSON.stringify({ t: 'update' })); } catch { /* already gone */ } }
    }
  }

  // Danger, judged only from the server's own simulation — never
  // from anything the client says: a blow dealt or taken within the
  // danger window, or a living monster close enough to be hunting
  // this hero (the same reach that makes it chase in tickMonsters).
  function inDanger(p, now) {
    // Sanctuary is absolute: a hero standing on town ground is in
    // no danger the pulse need respect — no hostile can follow
    // them in, bite them there, or even keep them as a quarry.
    if (isTownGround(Math.floor(p.x), Math.floor(p.y))) return false;
    if (now - p.lastCombatAt < cfg.pulseDangerMs) return true;
    for (const m of monsters) {
      if (m.deadUntil > now) continue;
      const ag = MONSTER_KINDS[m.kind].aggro;
      const dx = p.x - m.x, dy = p.y - m.y;
      if (dx * dx + dy * dy <= ag * ag) return true;
    }
    return false;
  }

  // -- death: the fallen bundle and the announcement ---------------------
  // A death is never a silent reset. The hero's carried pouch goods
  // — seeds, produce, golden acorns; NEVER gear, NEVER arrows —
  // spill where they fell as a fallen bundle under their name, and
  // the bundle waits there, holding a little light, until its
  // OWNER gathers it — no other hand may (item 55's law: giving,
  // not stealing). The fall is announced three ways: a note to
  // everyone online, a notice on the shared board, and a death
  // notice on the fallen hero's own screen. Then the wake, exactly
  // as it has always been: home at the green, whole.
  function fallPlaceName(tx, ty) {
    const z = zoneNameAt(tx, ty);
    if (z) return `in ${z}`;
    const t = homeTownAt(tx, ty);
    if (t) return `in the country of ${t.name}`;
    return 'in the wild country';
  }
  function killHero(p, now) {
    const tx = Math.floor(p.x), ty = Math.floor(p.y);
    const place = fallPlaceName(tx, ty);
    const seeds = store.seedsOf(p.id);
    const contents = {
      sapling: seeds.sapling || 0, garden: seeds.garden || 0, flowers: seeds.flowers || 0,
      berries: store.stackCount(p.id, 'berries'), blooms: store.stackCount(p.id, 'blooms'),
      herbs: store.stackCount(p.id, 'herbs'), honeycomb: store.stackCount(p.id, 'honeycomb'),
      acorns: store.pouchAcorns(p.id),
    };
    // Item 48, stage B: cuttings are pouch goods too — they
    // spill with the rest, each keeping the name of its giver.
    const cutStacks = store.stacksLike(p.id, 'cut:');
    if (cutStacks.length) {
      contents.cuts = {};
      contents.cutFrom = {};
      for (const r of cutStacks) { contents.cuts[r.item] = r.qty; contents.cutFrom[r.item] = r.gift_from || null; }
    }
    const carried = contents.sapling + contents.garden + contents.flowers
      + contents.berries + contents.blooms + contents.herbs + contents.honeycomb + contents.acorns
      + cutStacks.reduce((a, r) => a + r.qty, 0);
    let bundle = null;
    if (carried > 0) {
      for (const t of ['sapling', 'garden', 'flowers', 'berries', 'blooms', 'herbs', 'honeycomb']) {
        if (contents[t] > 0) store.takeStack(p.id, t, contents[t]);
      }
      for (const r of cutStacks) store.takeStack(p.id, r.item, r.qty);
      if (contents.acorns > 0) store.clearPouchAcorns(p.id);
      p.seeds = store.seedsOf(p.id);
      p.pouch = 0;
      bundle = store.addBundle(p.id, p.name, tx, ty, contents, now);
      rebuildObjects();
      broadcastObjects();
      sendInv(p);
    }
    const notice = `${p.name} fell ${place}.`;
    addWorldNotice(notice);
    for (const q of players.values()) {
      if (q !== p) sendNote(q, notice + (bundle ? ' Their bundle waits where they fell, holding a little light.' : ''));
    }
    if (p.ws.readyState === 1) {
      p.ws.send(JSON.stringify({ t: 'death', place, bundle: !!bundle }));
    }
    const s = spawnPoint();
    p.x = s.x + 0.5; p.y = s.y + 0.5; p.hp = maxHp(p);
    pCellsDirty = true; // the fall teleports the hero across the world; the index must not remember the old ground
    p.input.x = 0; p.input.y = 0;
  }

  // -- simulation tick ------------------------------------------------------------------
  function moveMonsterAxis(m, dx, dy, r, now) {
    const nx = m.x + dx, ny = m.y + dy;
    const tx = Math.floor(nx), ty = Math.floor(ny);
    if (m.kind === 3 && !inNook(tx, ty) && Math.hypot(tx - m.home.x, ty - m.home.y) > 7) return; // trolls keep to their own ground: the nook for the nook-born, a prowl around the lair for the hill alpha
    if (m.kind !== 3 && inNook(tx, ty)) return; // …and nothing else enters it
    // The town bar — no bad guys in town. Every step a hostile
    // takes in the world passes through this one door (chases,
    // wanders, drifts), and the door is shut against town ground:
    // a body that would come to touch sanctuary does not move.
    // One already standing there — a relic of the world before the
    // law — is not trapped by it: the bar refuses entry, never exit.
    if (!circleOnTown(m.x, m.y, r) && circleOnTown(nx, ny, r)) return;
    if (canStand(nx, ny, r, true, now)) { m.x = nx; m.y = ny; }
  }

  let lastZoneTopUp = 0;
  function tickMonsters(now) {
    // The company rule at work: a few times a minute, zones reckon
    // their tables against the heroes standing in them.
    if (now - lastZoneTopUp > 5000) { lastZoneTopUp = now; ensureZoneMonsters(); }
    const dt = TICK_MS / 1000;
    for (const m of monsters) {
      if (m.deadUntil > now) continue;
      if (m.hp <= 0) { m.hp = m.maxHp; m.deadUntil = 0; } // respawn restores
      if (now < (m.dazedUntil || 0)) continue; // conked: it neither chases nor bites
      const spec = MONSTER_KINDS[m.kind];
      // Contact damage, on a per-monster cooldown — and directional,
      // like every blow in the world: a bite lands only on a hero
      // standing in front of the beast, and never on a hero standing
      // on town ground, whose sanctuary no teeth may cross into.
      if (now >= m.biteCdUntil) {
        // Only heroes in the beast's own cells can be bitten;
        // the index names them, the same checks decide (round 2).
        eachPlayerNear(m.x, m.y, BITE_RANGE, (p) => {
          const dx = p.x - m.x, dy = p.y - m.y;
          if (dx * dx + dy * dy > BITE_RANGE * BITE_RANGE) return; // nearly on you, or no bite (item 51)
          if (isTownGround(Math.floor(p.x), Math.floor(p.y))) return; // sanctuary: no bad guys in town
          if (arcDot(m.fx, m.fy, dx, dy) < ARC_DOT) return; // behind the beast, its teeth find nothing
          p.hp -= Math.max(1, (m.atk ?? spec.atk) + (m.alpha ? 3 : 0) - effDef(p));
          p.lastCombatAt = now; // a blow taken is combat, for the pulse's sake
          m.biteCdUntil = now + 1000;
          if (p.hp <= 0) killHero(p, now);
          return false;
        });
      }
      if (now < m.moveCdUntil) continue; // a hold placed by tests or spawn
      // Chase a nearby player a little; otherwise wander slowly. The
      // troll never leaves its nook, and nothing but players may
      // cross the fellowship gate (canStand enforces both). A hero
      // standing on town ground is no target at all: no aggro is
      // carried into town, and a chase that reaches the border
      // simply ends there — the bar in moveMonsterAxis does the
      // stopping, and the drift below does the leaving.
      let target = null, bestD = Infinity;
      // The widest aggro in the world is the troll's 6 — inside
      // one ring of 8-tile cells. The nearest hero still wins;
      // only the asking got cheaper (perf round 2).
      eachPlayerNear(m.x, m.y, 6, (p) => {
        if (isTownGround(Math.floor(p.x), Math.floor(p.y))) return;
        const d = Math.hypot(p.x - m.x, p.y - m.y);
        if (d <= spec.aggro && d < bestD) { bestD = d; target = p; }
      });
      let vx = 0, vy = 0;
      if (target) {
        if (bestD > 0.85) { vx = (target.x - m.x) / bestD * spec.spd; vy = (target.y - m.y) / bestD * spec.spd; }
        else if (bestD > 0.01) { m.fx = (target.x - m.x) / bestD; m.fy = (target.y - m.y) / bestD; } // in teeth's reach: it turns to face its quarry
      } else if (nearTownGround(m.x, m.y, 2)) {
        // No quarry, and sanctuary is close: drift back toward home
        // country rather than lurking on the town's edge.
        const hx = m.home.x + 0.5 - m.x, hy = m.home.y + 0.5 - m.y;
        const hl = Math.hypot(hx, hy);
        if (hl > 0.5) { vx = (hx / hl) * spec.spd * 0.45; vy = (hy / hl) * spec.spd * 0.45; }
      } else if (Math.hypot(m.home.x + 0.5 - m.x, m.home.y + 0.5 - m.y) > 12) {
        // Strayed far from home: the random walk is unbiased, so
        // over a long session a zone's pack — and its alpha —
        // drifts tiles away from the lair it is named for, and a
        // hero can find the Warrens standing empty (the loop's
        // leg 7 stood at Grubjaw's lair with three beasts in
        // sight and no alpha, Jan 1). Beyond a dozen tiles the
        // drift turns homeward, the way the town-edge rule
        // already turns it: lairs keep their keepers.
        const hx = m.home.x + 0.5 - m.x, hy = m.home.y + 0.5 - m.y;
        const hl = Math.hypot(hx, hy);
        if (hl > 0.5) { vx = (hx / hl) * spec.spd * 0.45; vy = (hy / hl) * spec.spd * 0.45; }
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
        // A wanderer that has drifted to a town's edge turns back:
        // nothing camps the places where the fallen wake.
        let nc = null, nd = Infinity;
        for (const t of world.towns) {
          const d = Math.max(Math.abs(m.x - (t.cx + 0.5)), Math.abs(m.y - (t.cy + 0.5)));
          if (d < nd) { nd = d; nc = t; }
        }
        if (nc && nd <= 3.5) {
          const dx = m.x - (nc.cx + 0.5), dy = m.y - (nc.cy + 0.5);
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

  const zoneNotes = new Map(); // playerId -> zone name last announced
  function tickPlayers(now) {
    const dt = TICK_MS / 1000;
    for (const p of players.values()) {
      // Named country announces itself at its edge — once per entry.
      const zn = zoneAt(Math.floor(p.x), Math.floor(p.y));
      const zName = zn ? zn.name : '';
      if ((zoneNotes.get(p.id) || '') !== zName) {
        zoneNotes.set(p.id, zName);
        if (zn) sendNote(p, `${zn.name} — ${zn.alphaName} holds the lair here. Tread thoughtfully.`);
      }
      if (now - p.lastMvAt > 2500) { p.input.x = 0; p.input.y = 0; } // a lost client stops walking
      const ix = p.input.x, iy = p.input.y;
      if (!ix && !iy) continue;
      let spd = CLASSES[p.cls].speed + (p.fx && p.fx.speed ? p.fx.speed : 0);
      if (p.fx && p.fx.road && tileAt(Math.floor(p.x), Math.floor(p.y)) === 'd') spd *= 1 + p.fx.road;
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

  let lbCache = { at: 0, rows: [] };
  // The homestead feed's version (item 42): bumped by deeds in
  // onMessage, read per player in buildState.
  let hsVer = 1;

  function buildState(now) {
    if (now - lbCache.at > 2000) lbCache = { at: now, rows: store.top(8).map((r) => [r.name, r.renown]) };
    const plantings = store.allPlantings();
    const order = gardenOrder(plantings);
    const byPlot = new Map();
    const wild = [];
    for (const pl of plantings) {
      // Flags, shown not scored: 1 = watered (thriving), 2 = a great
      // tree (grown, with elbow room), 16 = a brightened row. Wild
      // plantings ride their own list and add, per viewer below:
      // 4 = holding light, 8 = the viewer's own.
      const ord = order.get(pl.id) || {};
      let flags = 0;
      if (isWatered(pl, now)) flags |= 1;
      if (ord.great && stageOf(pl, now) >= 2) flags |= 2;
      if (ord.bright) flags |= 16;
      // Item 64: bit 32 — this tree SHOWS fruit. On a plot the
      // fact is the world's (a grown, watered tree fruits for its
      // keeper on the yield rhythm, and anyone may see it laden);
      // in the wild the bit is per-viewer and set in the wp map
      // below, where the viewer is known. What you see is true.
      if (pl.plot_id >= 0 && pl.type === 'sapling' && stageOf(pl, now) >= 2 && isWatered(pl, now)) flags |= 32;
      // Item 57: bit 64 — a golden oak. Its crown is gold at
      // every stage; the whole town can see whose landmark it is.
      if (pl.golden) flags |= 64;
      const row = [pl.x, pl.y, PLANT_TYPES.indexOf(pl.type), stageOf(pl, now), flags];
      if (pl.plot_id >= 0) {
        if (!byPlot.has(pl.plot_id)) byPlot.set(pl.plot_id, []);
        byPlot.get(pl.plot_id).push([...row, pl.variety ?? -1]);
      } else {
        wild.push([...row, pl.planter_id ?? 0, pl.variety ?? -1]);
      }
    }
    const hs = store.allHomesteads().map((h) => [h.plot_id, h.owner_name, h.home_name, byPlot.get(h.plot_id) || []]);
    const ripe = [];
    for (const t of orchardTiles) if ((ripeAt.get(LK(t.x, t.y)) ?? Infinity) <= now) ripe.push([t.x, t.y]);
    const r2 = (v) => Math.round(v * 100) / 100;
    const ps = [], ms = [], pj = [];
    for (const p of players.values()) ps.push([
      p.id, p.name, p.color, r2(p.x), r2(p.y), p.level,
      Math.max(0, Math.ceil((p.hp / maxHp(p)) * 100)), faceIdxOf(p.face.x, p.face.y),
      p.wDef ? p.wDef.idx : -1,
      p.swingAt && now - p.swingAt < 400 ? now - p.swingAt : -1,
      CLASS_NAMES.indexOf(p.cls),
      CLASS_NAMES.indexOf(p.cls), // the wardrobe key: looks follow the class now
      p.aDef ? p.aDef.idx : -1,
    ]);
    monsters.forEach((m, i) => { if (m.deadUntil <= now) ms.push([i, m.kind, r2(m.x), r2(m.y), Math.ceil((m.hp / m.maxHp) * 100), m.alpha || '', m.variant || 0]); });
    // A projectile rides as [x, y, kind, heading]: the heading
    // (radians) is presentation only — it lets the client draw
    // the shaft along its own line of flight. No range, damage,
    // speed, or hit judgment reads it; the math never looks back.
    for (const pr of projectiles) pj.push([r2(pr.x), r2(pr.y), pr.kind, r2(Math.atan2(pr.vy, pr.vx))]);
    const fg = fgRows; // static rows, built in rebuildDerived (item 42) — readiness is reckoned per viewer at send time
    return {
      t: 's', ps, ms, pj, or: ripe, fg, lb: lbCache.rows, gt: now < gate.openUntil ? 1 : 0,
      st: gate.stones || [0, 0], hs, wp: wild,
    };
  }

  // Item 48 backfill: deal varieties to plantings planted
  // before varieties existed, from their own ground's terroir.
  for (const pl of store.allPlantings()) {
    if (pl.variety != null || !VARIETY[pl.type]) continue;
    let region = 'open';
    if (pl.plot_id >= 0) {
      const plot = world.plots.find((q) => q.plot_id === pl.plot_id);
      region = plot ? 'town' + plot.town_id : 'open';
    } else if (pl.home_town_id != null) {
      region = 'town' + pl.home_town_id;
    } else {
      const home = homeTownAt(pl.x, pl.y);
      region = home ? 'town' + home.id : 'open';
    }
    store.setPlantingVariety(pl.id, pickVariety(pl.type, region, pl.id));
  }

  const tickTimer = setInterval(() => {
    const now = Date.now();
    pCellsDirty = true; // heroes walked since the last tick; the index rebuilds on first ask
    // Pulse deadlines: miss one and you are removed — presence is the game.
    for (const [pid, rec] of [...pulses]) {
      if (now > rec.deadline) {
        const p = players.get(pid);
        pulses.delete(pid);
        // The bridge dies with the lapsed proof: a token must
        // never resurrect a session whose presence went unproven.
        store.delResume(pid);
        if (p) { players.delete(pid); try { p.ws.close(); } catch { /* gone */ } }
      }
    }
    // Item 46: while the world is held for renewal, nothing in it
    // moves, bites, ripens, or walks — the state still flows so
    // every hero sees the frozen world under the notice, and the
    // moment the new server starts, play simply resumes there.
    if (!updating) {
      tickMonsters(now);
      tickProjectiles(now);
      tickGate(now);
      // (The orchard is gathered by deed now — item 64. No tick grants it.)
      tickPlayers(now);
    }
    const base = buildState(now);
    // Area of interest: each player receives only the folk, monsters,
    // and forage within ~24 tiles of where they stand. The world's
    // shared facts — standings, homesteads, the village work, the
    // orchard's ripening — still flow to everyone, whole.
    const AOI_R2 = 24 * 24;
    // Item 42, second fix: the near() filter used to walk EVERY
    // entity in the world for EVERY viewer — at 150 heroes the
    // loop pegged a core doing ~15,000 distance checks per viewer
    // per tick, and the delivered state rate fell with it. The
    // entities are bucketed once per tick into AOI-sized cells;
    // a viewer now scans only their own cell and its eight
    // neighbours (a 72×72 field always covers the 24-tile circle),
    // then the same honest distance check decides. Nothing about
    // WHAT a viewer may see changes — only how fast it is found.
    const CELL = 24;
    const bucketize = (arr, xi, yi, off) => {
      const map = new Map();
      for (const e of arr) {
        const k = CELL24(Math.floor((e[xi] + off) / CELL), Math.floor((e[yi] + off) / CELL));
        let a = map.get(k);
        if (!a) map.set(k, a = []);
        a.push(e);
      }
      return map;
    };
    const bkPs = bucketize(base.ps, 3, 4, 0);
    const bkMs = bucketize(base.ms, 2, 3, 0);
    const bkPj = bucketize(base.pj, 0, 1, 0);
    const bkFg = fgCells; // forage cells are static between rebuilds (item 42)
    const bkWp = bucketize(base.wp, 0, 1, 0.5);
    for (const p of players.values()) {
      if (p.ws.readyState !== 1) continue;
      const act = currentAction(p, now);
      const near = (map, xi, yi, off) => {
        const cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL);
        const out = [];
        for (let gy = cy - 1; gy <= cy + 1; gy++) for (let gx = cx - 1; gx <= cx + 1; gx++) {
          const a = map.get(CELL24(gx, gy));
          if (!a) continue;
          for (const e of a) {
            const dx = e[xi] + off - p.x, dy = e[yi] + off - p.y;
            if (dx * dx + dy * dy <= AOI_R2) out.push(e);
          }
        }
        return out;
      };
      // The fog, honestly enforced: nothing is sent that stands in
      // the viewer's own darkness. What you can't see isn't whispered
      // — a hero is visible wherever their own light falls, a monster
      // or a forage source only where light reaches it for YOU.
      const litE = (x, y) => isLitAt(Math.floor(x), Math.floor(y), now);
      // The viewer's window of stamped light, so their client can
      // shade the ground truly: recomputed a few times a second,
      // sent only when it changes.
      p.ltTick = (p.ltTick || 0) + 1;
      let ltMsg;
      if (p.ltTick % 5 === 0 || !p.ltKey) {
        const LW = 51, LH = 39;
        const ox = Math.max(0, Math.min(world.w - LW, Math.floor(p.x) - (LW >> 1)));
        const oy = Math.max(0, Math.min(world.h - LH, Math.floor(p.y) - (LH >> 1)));
        const bytes = Buffer.alloc(Math.ceil(LW * LH / 8));
        for (let y = 0; y < LH; y++) for (let x = 0; x < LW; x++) {
          if (!stampLitAt(ox + x, oy + y, now)) continue;
          const i = y * LW + x;
          bytes[i >> 3] |= 1 << (i & 7);
        }
        const b64 = bytes.toString('base64');
        const key = ox + ',' + oy + ':' + b64;
        if (key !== p.ltKey) { p.ltKey = key; ltMsg = [ox, oy, LW, LH, b64]; }
      }
      const out = {
        ...base,
        ps: near(bkPs, 3, 4, 0).filter((e) => litE(e[3], e[4])),
        ms: near(bkMs, 2, 3, 0).filter((e) => litE(e[2], e[3])),
        pj: near(bkPj, 0, 1, 0).filter((e) => litE(e[0], e[1])),
        fg: near(bkFg, 0, 1, 0.5).filter((e) => isLitAt(e[0], e[1], now))
          .map((e) => [e[0], e[1], e[2], forageReadyFor(p, e[0], e[1], now) ? 1 : 0]), // readiness is personal now — reckoned per viewer
        or: base.or.filter((e) => isLitAt(e[0], e[1], now)),
        // Wild plantings are world things, seen like forage: only
        // nearby, and only where the viewer's light reaches. The
        // planter column is spent here — it becomes the "mine" flag
        // (8) and the "holding light" flag (4), and never rides on.
        wp: near(bkWp, 0, 1, 0.5).filter((e) => isLitAt(e[0], e[1], now))
          .map((e) => [e[0], e[1], e[2], e[3], e[4] | (e[4] & 1 ? 4 : 0) | (e[5] === p.id ? 8 : 0) | (treeFruitShowingFor(p, e, now) ? 32 : 0)]),
        me: {
          hp: Math.max(0, p.hp), max: maxHp(p), lv: p.level, xp: p.xp, xn: needFor(p.level),
          rn: p.renown, ov: p.overflow || 0, ac: p.pouch, wd: p.wDef ? p.wDef.idx : -1, ad: p.aDef ? p.aDef.idx : -1, cls: p.cls,
          plot: p.plotId, tn: townNameAt(p.x, p.y), zn: zoneNameAt(Math.floor(p.x), Math.floor(p.y)),
          ring: poolRingOf(p), pb: pendingOffer(p),
          bs: (p.boons || []).map((id) => { const b = BOON_BY_ID[id]; return b ? [b.name, specOfBoon(b), specShortOfBoon(b)] : null; }).filter(Boolean),
          sd: [p.seeds.sapling, p.seeds.garden, p.seeds.flowers, p.arrows],
          prompt: act ? [act.kind, act.label] : null,
        },
      };
      // Homesteads are the state feed's fat tail (item 42): the
      // whole world's plots and plantings — ~11 KB of the ~15 KB
      // message at 500 heroes, resent to everyone ten times a
      // second while standing still. Now the whole rides only when
      // a deed changed it, plus a slow staggered refresh (a hero's
      // every fiftieth state) so growth and ripening still arrive.
      // The client keeps the last whole it was sent.
      if (!p.hsSent || p.hsSeen !== hsVer || (p.ltTick % 25 === 1)) { p.hsSent = true; p.hsSeen = hsVer; }
      else delete out.hs;
      if (ltMsg) out.lt = ltMsg;
      p.ws.send(JSON.stringify(out));
    }
  }, TICK_MS);

  // The darkness breathes on its own slow clock, and what it changes
  // is written down on a slower one still.
  const darkTimer = setInterval(() => {
    const now = Date.now();
    darkTick(now);
    yieldTick(now);
    if (darkDirty && now - lastDarkSave > 30_000) { persistDark(); lastDarkSave = now; }
    if (now - lastSeenSave > 60_000) { flushSeen(); lastSeenSave = now; }
    if (now - lastPosSave > 30_000) { for (const p of players.values()) savePos(p); lastPosSave = now; }
  }, cfg.darkTickMs);

  // The pulse scheduler: a pulse falls due one interval after the
  // last answered one (or after entry). A hero in danger is not
  // asked — the scheduler reconsiders on the recheck cadence and
  // asks the moment they are safe — unless the wait has already run
  // past the deferral cap, when the asking happens anyway.
  const pulseTimer = setInterval(() => {
    if (updating) return; // item 46: no new proofs are asked while the world is held
    const now = Date.now();
    for (const p of players.values()) {
      if (p.ws.readyState !== 1 || pulses.has(p.id)) continue;
      if (now < p.nextPulseAt) continue;
      if (inDanger(p, now)) {
        if (!p.pulseDeferredSince) p.pulseDeferredSince = p.nextPulseAt;
        if (now - p.pulseDeferredSince < cfg.pulseDeferCapMs) continue;
      }
      p.pulseDeferredSince = 0;
      firePulse(p, now);
    }
  }, Math.min(cfg.pulseIntervalMs, cfg.pulseRecheckMs));

  function close() {
    clearInterval(tickTimer);
    clearInterval(pulseTimer);
    clearInterval(darkTimer);
    persistDark();
    flushSeen();
    for (const p of players.values()) { savePos(p); try { p.ws.terminate(); } catch { /* gone */ } }
    try { server.closeAllConnections?.(); } catch { /* older node */ }
    return new Promise((resolve) => { server.close(() => { try { store.close(); } catch { /* already closed */ } resolve(); }); });
  }

  return {
    app, server, store, close,
    listen: (...args) => server.listen(...args),
    internals: {
      players, monsters, projectiles, gate, pulses, tickets, pending, terrain, tileAt, passable,
      inDanger, isTownGround, moveMonsterAxis,
      maxHp, effAtk, effDef, fxOf, stageOf, plotIdAt, orchardTiles, ripeAt, poolRingOf,
      forageNodes, forageReady,
      pickVariety, varietyInTerroir, varietyDisplay, varietyCount, plantingDisplay,
      world, townNameAt, zoneNameAt, zones: () => zones, foundTown, maybeFoundTown, objList, addWorldNotice, ensureZoneMonsters,
      homeTownAt, bandOf, bandDistToCanvas, wildCapFor, effGrowthOf, isWatered, gardenOrder,
      stripeInfo: () => ({ configured: stripeConfigured(), priced: stripePriced(), ready: stripeReady(), priceCents: cfg.adPriceCents }),
      project: () => project,
      STONE_POS,
      dark: {
        isLitAt: (x, y, now) => isLitAt(x, y, now ?? Date.now()),
        stamp: (x, y, radius, durMs, now) => stampLight(x + 0.5, y + 0.5, radius, (now ?? Date.now()) + durMs),
        tickDark: (now) => darkTick(now ?? Date.now()),
        litUntil, alphaPeace, seenHas, ringOf,
      },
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
    updateToken: process.env.UPDATE_TOKEN || '',
    pulseTimeoutMs: Number(process.env.PULSE_TIMEOUT_MS || PULSE_TIMEOUT_MS),
    resumeGraceMs: Number(process.env.RESUME_GRACE_MS || RESUME_GRACE_MS),
    growMs: Number(process.env.GROW_MS || 30 * 3600_000),
    ripenMs: Number(process.env.ORCHARD_RIPEN_MS || 15 * 60_000),
    darkTickMs: Number(process.env.DARK_TICK_MS || DARK_TICK_MS),
    presenceLightMs: Number(process.env.PRESENCE_LIGHT_MS || PRESENCE_LIGHT_MS),
    killLightMs: Number(process.env.KILL_LIGHT_MS || KILL_LIGHT_MS),
    alphaPeaceMs: Number(process.env.ALPHA_PEACE_MS || ALPHA_PEACE_MS),
    waterSpanMs: Number(process.env.WATER_SPAN_MS || 24 * 3600_000),
    waterAllSpanMs: Number(process.env.WATER_ALL_SPAN_MS || 12 * 3600_000),
    plantWaterMs: Number(process.env.PLANT_WATER_MS || 1 * 3600_000),
    produceMs: Number(process.env.PRODUCE_MS || 8 * 3600_000),
    authorCredIds: (process.env.AUTHOR_CREDENTIAL_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    stripeSecretKey: process.env.STRIPE_SECRET_KEY || null,
    stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || null,
    adPriceCents: process.env.AD_PRICE_CENTS ? Number(process.env.AD_PRICE_CENTS) : null,
  });
  handle.server.listen(port, () => {
    console.log(`bot_free_world listening on http://localhost:${port} (rpId=${process.env.RP_ID || 'localhost'})`);
  });
}

module.exports = {
  createServer, generateTerrain, generateTownCanvas, carveRoad, CLASSES, MONSTER_KINDS,
  WEAPON_DEFS, ARMOR_DEFS, WEAPON_BY_ID, ARMOR_BY_ID, BOONS, BOON_BY_ID, ALL_BOONS, specOfBoon, specShortOfBoon, DROP_TABLE, ALPHA_DROPS, mayBear, lawOf,
  heftFraction, NATIVE_HEFT, HEFT_FRACTIONS, isExclusive, EXCLUSIVE_IDS,
  xpNeed, MAX_LEVEL,
  PLANT_TYPES, FORAGE, FORAGE_TYPES, STONES, GATE_TILE, PLOT_ANCHORS, WORLD_W, WORLD_H,
  FLOOR, VILLAGE, PLOT_W, PLOT_H,
  TOWN_NAMES, NOTABLE_DEFS, TOWN_W, TOWN_H, TOWN_GAP, VALE_ZONES,
  BELT, TERR_W, TERR_H, COMMONS_D, WILDS_D, wildCapFor,
  ARC_DOT,
  HERO_ARC_DOT,
  TICKET_TTL_MS, PULSE_INTERVAL_MS, PULSE_TIMEOUT_MS,
  PULSE_DANGER_MS, PULSE_RECHECK_MS, PULSE_DEFER_CAP_MS,
  RESUME_GRACE_MS,
};

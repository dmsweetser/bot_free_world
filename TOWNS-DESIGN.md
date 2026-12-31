# The Growing World — settled design (Daniel Sweetser, Dec 31, 2026)

Decided in conversation with Daniel on Dec 31, 2026. This is the spec for the
world-growth build. Daniel's rulings, in his substance:

## Towns
- The Vale (founding town) keeps **24 plots**. Land stays scarce on purpose.
- **Trigger:** when a newcomer arrives (registers) and finds no unclaimed plot
  in ANY town, a new town is generated at that moment, and the world grows for
  them. Everyone online hears about it.
- **Spawn:** newcomers always spawn in the **most recently created town**.
- A new town follows the Vale's grammar — green, notice board post, community
  chest, a ring of 24 claimable plots, burrow homes, orchard corner — but rolls
  a distinguishing character (river / hill / forest / lake flavor, layout
  variation, tree mix, one landmark feature). Same family, different faces.
- A **road** connects each new town to its nearest existing town — walkable
  the whole way, through the wilds.
- **Names** come from a prepped list, drawn in order, never reused:
  Miller's Hollow, Brambleford, Eastmere, Thistledown, Alderwick, Willowmere,
  Barrowfield, Copse End, Fenwick Hollow, Rook's Perch. (Daniel may edit.)
- **Notable locations** (towers, ruins, and the like) are procedurally seeded
  in each new town's region: a name, a permanent place, one small beat
  (a plaque, a cache, a view). Flavor names: The Broken Stair, Widow's Tower,
  The Sunken Chapel, The Old Quarry, Rook Tower, The Fallen Watch.
- **PERMANENCE:** once anything is generated — town, road, notable — it is
  permanently part of the world. The world persists in the database and
  accretes; nothing procedural is ever re-rolled or lost on restart.

## Shared life
- **One shared notice board** for the whole world. Every town has a board
  post; all of them open the same board (including sponsored notices).
- **Community chest replaces the barn-raising project.** Each town has a
  chest on its green with its OWN contents (goods are local; the board is the
  shared layer). Players deposit and take: seeds and golden acorns. Weapons
  and armor are earned, never traded. The chest keeps a ledger of giving
  ("3 garden seeds, from Daniel"). A whisper of standing for depositing,
  daily-capped so it can't be farmed. The Vale's barn remains as scenery and
  landmark; the bundle-carrying project loop is retired, its plaque stays.

## Economy
- **No currency. No prices. No selling.** (Daniel, agreeing with the
  recommendation, Dec 31, 2026.) The gift economy — found seeds, the chest,
  watering, standing for generosity — IS the economy. Golden acorns stay a
  treasure/fruit, never money. The only money in the world is at its edge:
  the real-money sponsored notices Daniel approves by hand.

## Still defaults (reversible on Daniel's word)
- Founding town is named "The Vale"; the list names towns from the second on.
- Chest contents are per-town (see above).
- Towns generate a good walk apart — a journey through the wilds, not an
  expedition, never a teleport.

## The Levitical territories + the garden law (Daniel, Dec 31, 2026 — the garden round)

- **Every new town is founded with its whole country**: a prescribed
  wildland belt of **44 tiles on every side** of its 46×52 canvas — a
  territory **134 × 140**, generated as one cloth at founding, the
  canvas at its heart. The belt sorts into three bands by distance
  from the canvas: **the Commons** (≤15: forage, notables, wild-
  planting country, no lairs), **the Wilds** (16–30: wandering
  monsters, rarer forage, caches), **the Marches** (31–44: the
  town's zones and their alphas — zones seed ONLY here). **No bad
  guys in town** (Daniel's addendum, Dec 31, 2026): no monster
  spawn point — lair or wanderer — is ever generated inside a
  belted town's canvas, and wanderers do not camp its Commons
  either. (Whether hostiles may *wander* across town ground is a
  movement rule for a later round; generation never starts them
  there.)
  Territories meet belt-to-belt; every tile belongs to some town's
  country, and a town record carries its territory bounds so any
  coordinate's home town is derivable. The road crosses both
  countries between greens, as before. **The Vale does not change**:
  its 64×64 grid is its territory — the founding country, measured
  before the measuring.
- **Grid gardens**: a plot's plantings are squares of its grid,
  chosen one by one. Plants carry a **water state**: growth gathers
  only while a plant has water; a dry plant's growth *pauses* — it
  never wilts, never dies, is never punished. Watering is two-sized:
  one square by hand (a deep drink, ~a day) or the whole garden at
  once (a shorter drink for every plant). Neighbors may water, as
  ever. **Well-ordered is shown, never scored**: a tree with a free
  adjacent square grows *great*; flowers beside a garden row
  *brighten* it (double yield). **Fruitfulness is for giving**:
  thriving grown plants yield produce on timers — baskets of
  berries, cut blooms, the occasional golden acorn — into the
  owner's pouch, giftable through the chest like seeds.
- **Wild planting**: a pouch seed may be planted on open grass or
  forest floor anywhere in the wilds — never path, road, water,
  rock, buildings, greens (town hearts), or plots — with **breathing
  room** (~2 tiles from any other planting). The measure of wild
  plantings grows with level: **6 at level 1, +3 per level, ceiling
  24**; at the measure, planting refuses plainly and names the
  release path. A planter may **release** a wild planting: it stays
  in the ground as wild growth, uncounted, no longer theirs. A
  tended wild planting **holds light** (~3 tiles) against the
  Darkness while its drink lasts; untended it sleeps and revives at
  a watering. Every wild planting records its planter and its home
  town.
- **Safeguards**: plantings render organically (seed-varied, staged)
  — never crisp pixels; spacing and caps keep formations sparse;
  fog means a wild pattern has almost no audience; and the /author
  console lists every planting (planter, kind, place, state) with a
  remove that returns the tile to the wild.

# Bot-Free World — Final Phase Design

*Groundwork for the final phase, prepared Dec 31, 2026. This document is the
builder's brief for three bodies of work: (a) a full cosmetic overhaul —
landing screen included — aimed at the Baldur's Gate / Diablo era's richness
within the game's top-down storybook form; (b) expanded item diversity inside
the existing systems; (c) a local playthrough loop (play → fix/improve →
replay) judged on Daniel's three metrics: **does it look good, does
everything function, and is it fun.***

*Daniel's shipping rule for this phase (Dec 31, 2026): the work ships
PROGRESSIVELY. Every increment below is independently deployable — its own
commit, its own deploy, its own check-in he can open and look at. No giant
reveal at the end. The playthrough loop runs between increments (smoke form)
and after them (full form).*

## Standing constraints (read first, they govern everything below)

- **The cap is hard: 262,144 bytes for `public/index.html`, raw, as served**
  (enforced by `test/client-size.test.js`). Current size at design time:
  **142,865 bytes → 119,279 bytes of headroom.** If any increment cannot fit
  its work inside the ledger in §1.4, it stops and Daniel is asked before a
  single byte goes over. `server.js` is *not* under the cap (item defs live
  there), but the client's catalog mirrors are.
- **Local-only testing, always.** The standing rule: no bot ever enters the
  live world. All playthroughs and parades run against throwaway localhost
  instances with temporary databases. Deploys are verified droplet-side and
  through public read-only paths only; Daniel is the sole live tester.
- **Append-only wire format.** `WEAPON_DEFS` / `ARMOR_DEFS` order in
  `server.js` is a wire format — new gear is APPENDED, never reordered. The
  client's `WCAT` / `ACAT` arrays and the per-index draw arrays (`WBL`,
  `WBC`) must be appended in the same order or every hero's drawn gear
  shifts.
- **No new mechanics, no currency.** Item breadth rides the systems that
  exist: heft law (100 / 70 / 45), drops from monsters/alphas/caches, forage,
  produce, the chest. Nothing below adds a system.
- **Privacy law.** New stored data ships with its honest `/privacy` line in
  the same build. This phase stores nothing new: new items are rows in the
  existing inventory/gear tables, new art is code. The builder verifies this
  claim in each increment and says so in the report.
- **Deploy discipline (every increment, no exceptions):** both commit
  trailers (`Made by Muse (Meta's personal AI agent) at Daniel Sweetser's
  direction.` + `Co-Authored-By: Muse <noreply@muse.ai>`); push +
  `git ls-remote` verification; fresh keeps; production DB backup;
  `git archive` to /opt/botfreeworld; **restore the host compose from
  `docker-compose.host.keep` after extraction**; rebuild the image;
  recreate only `botfreeworld-app-1`; verify droplet-side + public path
  (healthz, served byte count) + neighbors (MyCashDot, LicketySplit);
  `.env` byte-identical; Daniel's hero rows before/after identical.

## Where the renderer stands today (the facts this plan builds on)

- One self-contained HTML file. Sprites are **pre-rendered once** into
  offscreen canvases at `TS = 96` px/tile (`buildSprites()`), seeded by
  `rng()` / `hash(x,y)` so variation is deterministic per tile. Floors:
  grass ×6 variants, dirt ×3, forest floor ×3, hollow ×3, plot ×2, water
  (per-tile shoreline sprites), bridge. Tall sprites: tree ×2, oak, orchard,
  bush, hedge, rock, hill. Objects: burrow, board, standing stone, Stone of
  the Promise, tower, ruin, chapel, chest, lair, coppice, log pile, crates,
  build site, barn wall/roof.
- The frame (`frame()`): fill unseen-dark `#04050a` → `drawFloor` per tile
  (sprite + live overlays: water sparkle/shore shimmer, path wear, swaying
  grass tufts, wildflower ready-states) → plot borders → one y-sorted pass
  (`drawTall`, `drawObj`, `drawPlant`, `drawMonster`, `drawFigure`) →
  projectiles → **per-tile darkness overlay** (remembered =
  `rgba(9,11,26,0.55)`, unseen = `#04050a`) → one warm radial pool around
  the local hero → nameplates → 30 drifting leaf/pollen particles. CSS
  `#grade` and `#vig` overlays already sit over the canvas.
- Figures are drawn procedurally every frame: `drawFigure` composes cloak
  (12 named hues via `cloakCol`), face variants (`FV` facings), `drawWeapon`
  (per-kind branches; blades keyed by the per-index `WBL`/`WBC` length/color
  arrays; the swing sweep is drawn as the server's ±60° arc law), `drawArmor`
  and `drawKitGear` (class wardrobe). Monsters likewise: `drawMonster`,
  kinds 0–3 with 3 variants each (goblin spearman/brute/sneak; wolf
  grey/black/scarred; spider brown/black/red-marked; troll ×2), alphas at
  1.32× scale with a gold aura gradient.
- The gate: a 660×190 canvas painting (flat sky gradient, two hill
  silhouettes, one river stroke, one path stroke, 5 trees, 2 burrows,
  orchard dots) over a parchment `.sheet` (Georgia serif, `#f7f0da → #eee0ba`
  gradient, gold border). Class cards use the small `drawCardHero` portraits.
- UI in-game: dark-green glass panels (`rgba(14,22,12,.78)`), system-ui
  type, ♥-glyph hearts, a 112px minimap with its own flat palette (`MMC`).

---

# §1 — Art direction: what made that era rich, and how this renderer gets it

The Baldur's Gate / Diablo look is not one trick; it is seven disciplines
stacked. Each is named below with the concrete technique available in THIS
canvas renderer, its byte-cost character (source bytes in the one file —
the only currency), and where it wins most. The increments in §1.3 are
built from these rows.

### 1.1 The seven qualities

**1. Palette discipline.** Those games hold a scene together with a tight,
earthy palette — ochres, moss, bone, iron — with saturated color reserved
for magic, blood, and gold. *Here:* the palette already leans that way
(storybook greens, `#ffd23e` gold as the single hot accent). Technique:
define one shared JS palette object of named tones (ground, wood, stone,
iron, bone, gold, blood) and route the sprite painters through it instead
of per-function hex literals; reserve the hottest saturation for the
Promise stone's sun disc, ripe fruit, alpha auras, and the prompt pill.
*Cost: cheap* (a constants block + touch-ups, ~1–2K, and it SAVES bytes on
later passes by ending re-invention). *Wins most:* everywhere, but felt
first on terrain and the gate.

**2. Ground texture variation.** Era ground is never a repeating tile: it
is mottled, worn, and locally specific. *Here:* the machinery exists —
`speck()`, seeded `rng()`, 6 grass variants — but floors are still one
sprite per tile with hard square edges. Techniques: (a) more variants
(grass 6→10, dirt 3→5, forest 3→5) with baked-in micro-detail (flower
flecks in meadow grass, leaf litter on forest floor, pebble beds on
hollow); (b) a second, larger-scale mottling layer — a few big soft
ellipses of tone drawn per-tile from a 4×4 hash so neighboring tiles share
a "field" of color the way a painted map does. *Cost: moderate* (each
sprite painter is 300–600 bytes; variant bumps are the cheapest richness
per byte in the whole plan). *Wins most:* terrain — 80% of every screen is
ground.

**3. Edge treatments.** The single biggest tell between "tile game" and
"painted world" is what happens at boundaries: BG/Diablo ground blends —
grass fingers into dirt, shores foam, paths feather out. *Here:* water
already does this properly (per-tile shoreline sprites in
`waterTileSprite`); land boundaries are hard cuts. Technique: a
neighbor-aware edge pass in `drawFloor` — for each floor tile, check the
4 neighbors; where the neighbor is a different floor family, draw a
seeded transitional overlay (grass fringe strokes over dirt, dirt scuff
over grass, stone dust at hollow edges, dark waterline at shores). One
generic function keyed by (mine, theirs) pairs, drawn from the existing
speck/stroke vocabulary. *Cost: moderate* (~4–6K for the pair table +
stroke sets) and it touches every screen the player ever sees. *Wins
most:* terrain, town (paths through the green), shores.

**4. Prop clutter.** Era scenes are *lived in*: barrels, fences, rubble,
signs, weeds in the corners. Empty ground reads as a test level. *Here:*
a good object set exists but the ground between objects is bare.
Techniques: (a) a hash-scatter overlay in `drawFloor` for grass/dirt/
forest tiles — pebbles, twigs, leaf-fall, tiny flowers, cracked earth —
denser near paths and plots, absent on water/bridge (the existing tuft/
leaf/pebble code at `h<0.74` is the seed of this; generalize it); (b) a
handful of new tall sprites where clutter becomes silhouette: fence run,
well, lantern post, hay bale, signpost, mushroom ring. *Cost: moderate*
(scatter ~2–3K; each new sprite 0.5–1K). *Wins most:* town and the Commons
(the most-visited ground), then roads.

**5. Sprite shading and volume.** Era sprites sit IN the world because
they are lit from one side and grounded by shadow. *Here:* `canopy()`
already does 3-tone blob shading for trees and `trunk()` shades a dark
side; figures and monsters use flat fills with highlight dots, and blob
shadows are inconsistent (some sprites bake them, figures use
`shadow()`). Techniques: extend the canopy pattern — a shared
`shade3(base, mid, light)` habit for figures' cloaks and monsters' bodies;
a consistent contact shadow under every actor (one soft ellipse, alpha by
size); a rim/highlight pass on metal (armor bands in `drawArmor` get a
top-light stripe per material: iron, star-silver, leather, cloth). *Cost:
moderate-high* (figure and monster functions are the largest in the file;
a careful pass is 10–16K). *Wins most:* heroes (the emotional center),
then monsters.

**6. Atmospheric light and shadow.** Diablo is a lighting game: darkness
is a substance, light pools and falls off, and sources glow. *Here:* the
Darkness is per-TILE flat overlays — truthful (it mirrors the server's
fog) but blocky; only the local hero gets a radial warm pool; notables
and the Promise stone already glow (`drawTall` 'S' radial). Techniques:
(a) a **light-canvas compositor**: each frame, after the world pass, draw
the darkness to an offscreen at tile resolution, blur it one step
(offscreen scaledown/upscale — canvas does this for free via drawImage
smoothing), and composite so lit edges fall off in a curve instead of a
staircase — the server's `shadeAt` truth is untouched (the blur only
softens the boundary between shades the server already sent; it must
never brighten a tile the server calls unseen — clamp the composite so
unseen tiles stay `#04050a`); (b) visible glow pools at every PERMLIT
light source (board, chest, chapel, Promise stone, held lamps) drawn
like the hero's pool; (c) a fraction more particle life (fireflies in
dark country, dust in light) using the existing particle system; (d) CSS
grade/vignette already exist — retune, don't rebuild. *Cost: moderate*
(compositor ~5–7K; glows ~2K; particles ~1K) plus a real performance
watch-item (see Risks). *Wins most:* the Darkness — the signature system
— and every night walk; second, town at rest.

**7. UI materiality.** Era UI is *stuff*: parchment, carved wood, iron
bands, wax seals. *Here:* the gate already has the parchment sheet; the
in-game panels are flat dark glass. Techniques (mostly CSS, the cheapest
bytes in the plan): parchment/wood/leather gradient stacks + 1px
highlight/shadow bevels on `.panelbox`, `#boardCard`, `#chestCard`,
`#drawer`, `#startCard`; Georgia serif for panel headings (the gate's
voice, carried in-game); the prompt pill and buttons get a bevel and a
material hover; hearts stay glyphs but gain a drawn drop-shadow seat;
minimap gets a wooden frame ring. *Cost: cheap* (~4–6K, nearly all CSS).
*Wins most:* board/chest/drawer — the panels a player opens every visit.

### 1.2 What NOT to do (era honesty)

- No isometric conversion, no pre-rendered image assets, no sprite
  sheets from disk: the world's law is one file, all art in code. The era
  bar is *richness and mood*, reached with this renderer's own means.
- No day/night cycle, no weather system: atmosphere deepens the existing
  light, it does not add a clock.
- No softening that lies: the fog is server-enforced truth. Cosmetic
  falloff may only interpolate between shades already revealed.

### 1.3 The increment plan — progressive, independently deployable

Order rationale: **ground first** (it is most of every screen and every
later screenshot is judged on it), **the gate second** (the first thing
anyone sees, and the page Daniel opens most), **light third** (it
multiplies every surface painted before and after it), then the hero,
then new things to find, then the beasts, then the lived-in clutter,
then the larder, then the panels. Each increment: build → parade
checkpoint → smoke playthrough (§3.4) → commit → deploy → Daniel looks.
An increment ships only when its parade sheet and smoke route pass.

---

**Increment 1 — The Ground Beneath** *(terrain richness + edges)*
- Work: palette constants block (§1.1.1); grass 6→10 variants, dirt 3→5,
  forest 3→5, hollow 3→4, plot 2→3 (furrow direction variety); the
  large-scale mottling layer; the neighbor-aware edge-blend pass for
  grass↔dirt, grass↔forest, dirt↔hollow, grass↔plot, and shore darkening
  under the existing waterline sprites.
- Parade checkpoint: `terrain` sheet re-shot + one new strip in the
  parade harness showing the five boundary pairs side by side.
- **What Daniel sees:** the Vale stops looking tiled. Paths melt into
  grass, the green varies like a real field, forest floor deepens.
- Est. **+16K** client bytes.

**Increment 2 — The Painted Gate** *(landing overhaul)*
- Work: the gate painting repainted in layers — sky with sun glow and
  slow clouds, three hill layers with atmospheric fade (distant hills
  bluer/paler), tree clusters built from the world's own `canopy()`
  language at three scales, the river given banks, sparkle, and a
  bridge; the path given stones and wear; burrows with lit windows and
  chimney smoke; an orchard row in perspective; one small hero figure
  walking the path (the world's promise: someone lives here). Sheet
  materiality: fiber speckle in the parchment gradient, a drop-cap on
  the welcome text, the disclaimer box given a wax-seal gold rule.
  `drawCardHero` portraits gain the 3-tone shading of §1.1.5 so the
  class cards match the in-game figures to come.
- Parade checkpoint: gate screenshot at desktop + phone widths (the
  parade harness gains a gate sheet).
- **What Daniel sees:** opening the site feels like opening the cover
  of the storybook the game claims to be.
- Est. **+9K**.

**Increment 3 — Light & Air** *(atmosphere)*
- Work: the light-canvas compositor with soft falloff (clamped to
  server truth, §1.1.6a); glow pools at PERMLIT sources (board, chest,
  chapel, Promise stone, standing stones when lit, held wild-lamps);
  other heroes' rings get the same warm pool the local hero has;
  particles 30→~55 with fireflies that only exist in dark country and
  dust motes in light; `#grade`/`#vig` retuned a shade deeper.
- Parade checkpoint: `light-states` sheet re-shot; one in-world dusk
  walk screenshot from the smoke route.
- **What Daniel sees:** darkness becomes a substance with edges like
  dusk instead of graph paper; town glows from across the green; a
  lamp in the wilds is a pool you walk toward.
- Est. **+13K**.

**Increment 4 — The Hero, Weighted** *(figures)*
- Work: `drawFigure` shading pass — cloaks in 3 tones with a lit side
  and a shadow side keyed to facing; faces gain a shadow plane and
  cheek light; hair masses shaded like canopy; `drawArmor` material
  bands (iron mid-grey + top-light stripe, star-silver near-white
  glint, ring-mail link pattern at draw scale, leather grain, cloth
  folds); `drawKitGear` class details sharpened (warden's thorn
  pauldrons, wayfarer's quiver + strap, lorekeeper's book + star
  clasp, gardener's tool roll + apron pocket); walk cycle gains weight
  (shadow squash on the step, cloak sway phase); the swing sweep gains
  a trailing fade so the ±60° arc reads as motion, not geometry.
- Parade checkpoint: `heroes` sheet re-shot at parade scale.
- **What Daniel sees:** his Gardener looks like a person with cloth,
  iron, and weight — the figure he'd pick out of a BG crowd shot.
- Est. **+14K**.

**Increment 5 — New Steel, New Cloth** *(items I: weapons + armor, §2)*
- Work: the §2 weapon/armor tables appended server-side; client
  `WCAT`/`ACAT`/`WBL`/`WBC` appended in step; two new weapon kinds
  drawn (`spear`, `sickle` branches in `drawWeapon`); drop/cache wiring
  per §2.4.
- Parade checkpoint: `heroes` sheet variant wielding a spear and a
  sickle (one added parade row).
- **What Daniel sees:** new names in the pack with honest heft numbers;
  a spear's reach he can feel; finds start surprising him again.
- Est. **+4K** client (the rest is server-side, uncapped).

**Increment 6 — Beasts with Presence** *(monsters + alphas)*
- Work: `drawMonster` shading pass per kind — goblin skin 2-tone +
  gear variety per variant (the sneak's hood was the start; give the
  spearman a shield boss and the brute a jaw strap in light/shadow);
  wolf coat shading with a lit spine and dark legs (the "read as pigs"
  lesson: silhouette first — ear/tail/muzzle proportions re-checked at
  parade scale); spider leg articulation (segmented legs, knee joints —
  the known weakest kind, given its full pass here) and abdomen
  markings per variant; troll stone-and-hide shading, the Boulderback
  crown repositioned so his HP bar no longer hides it (known nit);
  alphas: aura gains a slow pulse and a ground ring of disturbed earth;
  lair sprites gain bones/spoor variety by zone kind. Hit feedback: a
  90ms white-red flash and a 2px knock-shake on the struck monster
  (client-side reading of hp deltas already on the wire).
- Parade checkpoint: `monsters` + `trolls` sheets re-shot.
- **What Daniel sees:** beasts with bulk and menace; an alpha is an
  event before it is a fight.
- Est. **+16K**.

**Increment 7 — A Lived-In Vale** *(props, clutter, town detail, plants)*
- Work: the generalized ground-scatter system (§1.1.4a); new tall
  sprites: fence run, well, lantern post (a PERMLIT glow source —
  pairs with Inc 3), hay bale, signpost, mushroom ring; burrow/chapel/
  tower/board detail passes (window light at lit tiles, board papers
  that match the board's real notices count in spirit — keep static);
  `drawPlant` richness: garden rows gain soil mounds per square, flower
  beds gain variety by hash, young trees gain a stake and tie, great
  trees spread a root flare; orchard and bush ready-states get a
  fuller fruit set.
- Parade checkpoint: `terrain` sheet re-shot (new sprites join the
  strip) + a town-green screenshot from the smoke route.
- **What Daniel sees:** the town feels inhabited and the gardens look
  gardened; the walk from the green to his plot passes things.
- Est. **+15K**.

**Increment 8 — The Full Larder** *(items II: drops, forage, produce, §2)*
- Work: §2.5–2.6 — alpha/drop table broadening completed, two new
  produce items (Herb Bundle, Honeycomb) wired through yield, pouch,
  chest, and the state feed; cache bundles gain the new produce.
- Parade checkpoint: none (content, not art) — the smoke route's
  garden/chest legs are its checkpoint.
- **What Daniel sees:** chests and pouches hold new gifts; an alpha's
  fall is a small celebration of variety.
- Est. **+2K** client.

**Increment 9 — Panels of Wood & Parchment** *(UI materiality)*
- Work: §1.1.7 in full — material stacks and bevels on all panels,
  serif panel headings, button materials, minimap frame, prompt pill
  seat, hearts seated on shadow; the drawer gains section rules in
  gold; board/chest cards gain a parchment variant (they are paper
  things in-world). Touch targets and layout do not move (Krista-proof:
  nothing relocates).
- Parade checkpoint: board + chest + drawer screenshots from the smoke
  route at desktop and phone widths.
- **What Daniel sees:** every panel he opens feels made of something.
- Est. **+6K**, nearly all CSS.

### 1.4 The byte ledger (client `index.html` only)

| | Bytes |
|---|---|
| Current size (design time) | 142,865 |
| Inc 1 — Ground | +16,000 |
| Inc 2 — Gate | +9,000 |
| Inc 3 — Light & Air | +13,000 |
| Inc 4 — Heroes | +14,000 |
| Inc 5 — Items I (client share) | +4,000 |
| Inc 6 — Monsters | +16,000 |
| Inc 7 — Props & clutter | +15,000 |
| Inc 8 — Items II (client share) | +2,000 |
| Inc 9 — UI materiality | +6,000 |
| **Planned additions** | **+95,000** |
| **Projected final size** | **≈ 237,865** |
| Playthrough-loop fix reserve (held, spent only on §3 fixes) | 10,000 |
| Unallocated slack under the cap | ≈ 14,279 |
| **Hard cap — never cross without Daniel's word** | **262,144** |

Rules of the ledger: estimates are ceilings per increment, not targets —
an increment that comes in under leaves its change in the slack; an
increment that would come in over must cut scope or stop and ask. The
combat & camera round (building as this is written) will move the
starting figure; the builder re-measures on day one and re-baselines
this table in the first increment's report. Server-side growth
(`server.js`, item tables) is uncapped but kept tidy — breadth there is
nearly free, which is precisely why §2 is generous.

### 1.5 Risks the builder watches

- **Frame cost of the light compositor (Inc 3).** The blur composite is
  one extra offscreen pass per frame at tile resolution — cheap on
  desktop, to be verified on a phone-class viewport in the smoke route
  (frame time, not vibes: if the median frame on the parade viewport
  regresses visibly, fall back to a 2-step falloff drawn with nested
  rects, which is uglier but free).
- **Determinism.** All new scatter/variation must key off `hash(x,y)` /
  seeded `rng()` — never `Math.random()` in a painter — so every player
  sees the same Vale and parade sheets are reproducible.
- **The remembered shade is a promise.** Inc 3's falloff must not leak
  silhouettes of things in unseen tiles; when in doubt, the tile stays
  black and the art loses. The darkness tests pin this.

---

# §2 — The expanded item table

### 2.1 The balance frame (fitted to, never above)

- Universal weapon damage runs 0 (Hedge Knife) → 10 (Star-forged Blade).
  **No new universal weapon exceeds 9**, and only one ties 10 by being
  slow (the Greatbow). The exclusives (11 / 9-with-daze / 9-at-range-13 /
  9-at-reach-1.95) remain the ceiling and the treasure.
- Universal armor protection runs 0 → 7 (Star-silver Mail). **No new
  universal armor exceeds 7**, and the one that ties it pays more speed.
  The Oathworn Mail (8) stays alone at the top.
- Cooldowns 260–900ms, melee reach 1.45–2.4, bow range 6–12 — all new
  entries live inside the existing envelope. Heft fractions do the rest:
  a Gardener swinging a heavy newcomer at 45% is a choice, not a bug,
  and the pack shows the number plainly, as it already does.
- Drop probabilities stay in the existing bands: regular-kind gear
  .05–.25, troll .10–.25, alpha standards .20–.60, caches from the
  CACHE_GEAR pool. Exclusives' sources and rates are **unchanged** —
  breadth must not dilute the treasure.
- Feel target: with four monster kinds now carrying real tables (the
  wolf gains one), an evening's hunting and gathering should surface a
  *new-named* find roughly weekly for a regular player — interesting
  often, never a rain.

### 2.2 New weapons (14) — appended to `WEAPON_DEFS` in this order

| id | Name | kind | heft | dmg | cd | reach/range | Flavor / who smiles |
|---|---|---|---|---|---|---|---|
| coppice-bill | Coppice Bill | hatchet | light | 2 | 260 | 1.45 | the fastest hands in the Vale; a woodman's hook |
| reaping-sickle | Reaping Sickle | sickle* | light | 3 | 300 | 1.5 | the Gardener's everyday iron, honest in a fight |
| herdsman-sling | Herdsman's Sling | sling | light | 3 | 420 | range 7 | a step up from the first sling, still stoneless-cheap |
| rowan-wand | Rowan Wand | staff | light | 4 | 460 | 1.7 | the Lorekeeper's walking wand, rowan against ill luck |
| barrow-dagger | Barrow Dagger | blade | light | 4 | 300 | 1.45 | cold little knife from the marches' old places |
| foresters-axe | Forester's Axe | hatchet | medium | 6 | 420 | 1.55 | working axe, working weapon |
| militia-spear | Militia Spear | spear* | medium | 5 | 430 | **2.3** | reach is its whole argument — first spear in the world |
| pilgrims-staff | Pilgrim's Staff | staff | medium | 5 | 480 | 2.0 | long, plain, and farther than you think |
| fen-bow | Fen Bow | bow | medium | 6 | 520 | range 9 | yew-dark bow from the wet country |
| rangers-blade | Ranger's Blade | blade | medium | 7 | 350 | 1.65 | the best medium blade that isn't treasure |
| executioners-axe | Executioner's Axe | hatchet | heavy | 9 | 560 | 1.6 | slow as a verdict |
| blackwood-maul | Blackwood Maul | hatchet† | heavy | 9 | 600 | 1.55 | drawn long-hafted via `WBL`/`WBC`; a fence-post of a weapon |
| starfall-spear | Starfall Spear | spear* | heavy | 9 | 500 | **2.4** | the longest reach in the world, short of Farshot's string |
| hollow-greatbow | Greatbow of the Hollow | longbow | heavy | 10 | 900 | range 12 | ties the Star-forged ceiling and pays for it in draw time; a Warden's bow (70% for Wayfarers, 45% for the light classes — the pack says so) |

\* `sickle` and `spear` are the phase's only two new weapon *kinds*
(new branches in `drawWeapon`: the sickle a short crescent on a haft,
the spear a long shaft with a leaf head, thrust along the facing).
Every other newcomer reuses an existing kind's drawing, with `WBL`/`WBC`
entries giving blades their length and metal. † The maul rides the
hatchet branch with the longest `WBL` entry and a dark head color —
a deliberate economy, noted so nobody "fixes" it into a new kind.

### 2.3 New armor (8) — appended to `ARMOR_DEFS` in this order

| id | Name | heft | def | spd | Note |
|---|---|---|---|---|---|
| quilted-coat | Quilted Coat | light | 1 | 0 | fills the empty first rung above the Cloth Coat |
| pilgrims-weave | Pilgrim's Weave | light | 2 | 0 | `lore: true` — the second lore-bearing cloth, for Lorekeepers who walk |
| wolfhide-mantle | Wolfhide Mantle | light | 3 | +0.10 | the wolf's own coat, worn the other way; drops from wolves (below) |
| thornweave-shawl | Thornweave Shawl | light | 2 | +0.05 | bramble-proof gardener's wear |
| boiled-leather | Boiled-Leather Cuirass | medium | 4 | −0.10 | medium armor finally has a second citizen (only the Gambeson lived there) |
| road-brigandine | Brigandine of the Road | medium | 5 | −0.15 | riveted plates in cloth — the medium ceiling |
| ironwood-plate | Ironwood Plate | heavy | 6 | −0.30 | between Ring Mail and Star-silver; troll-country wood, iron-hard |
| barrow-kings-mail | Barrow King's Mail | heavy | 7 | −0.40 | ties Star-silver's protection, pays more speed, wears older and darker |

### 2.4 Where each find lives (drop-table assignments)

Existing tables, for reference — goblin: hatchet .16, longknife .08,
arrows; **great wolf: no gear at all today**; spider: thornwood staff
.05; troll: bright sword .25, ring mail .20, star-forged .18, arrows.
Alpha tables carry the standards at .30–.60 and the exclusives at
.06–.12. CACHE_GEAR today: longknife, short bow, gambeson, lore robe,
ring mail, shepherd's crook.

- **Goblin** (`DROP_TABLE[0]`): + Coppice Bill .12, + Reaping Sickle .06.
- **Great wolf** (`DROP_TABLE[1]`): + **Wolfhide Mantle .12** (its first
  gear — the hide off its back, the most natural drop in the world),
  + Barrow Dagger .05.
- **Forest spider** (`DROP_TABLE[2]`): + Rowan Wand .05, + Thornweave
  Shawl .06.
- **Cave troll** (`DROP_TABLE[3]`): + Ironwood Plate .15, + Blackwood
  Maul .12, + Greatbow of the Hollow .10.
- **Alphas** (each `ALPHA_DROPS` table gains two or three, standards
  band): Grubjaw's (goblin): + Forester's Axe .35, + Militia Spear .30;
  Greyfang's (wolf): + Fen Bow .35, + Wolfhide Mantle .30; the Widow's
  (spider): + Pilgrim's Staff .35, + Pilgrim's Weave .30; Boulderback's
  (troll): + Executioner's Axe .30, + Starfall Spear .25, + Barrow
  King's Mail .20, + Road Brigandine .30. Exclusive entries and rates
  in all four tables are untouched.
- **Notable caches** (`CACHE_GEAR`): + Forester's Axe, Boiled-Leather
  Cuirass, Pilgrim's Staff, Fen Bow, Quilted Coat, Herdsman's Sling —
  the pool grows 6 → 12, all mid-road pieces a finder is glad of.
- Nothing new enters the chest's gift rules: universals stay
  earned-never-traded, exclusives stay the only giftable gear, exactly
  as the redesign left the law.

### 2.5 Produce & forage breadth (2 new items, no new systems)

Produce today: garden rows → baskets of berries (double from a
brightened row), flowers → cut blooms, trees → golden acorns, on the
produce timer. Two additions ride the same timer, the same pouch stacks,
and the same chest list (`CHEST_ITEMS`):

| id | Name | Source | Note |
|---|---|---|---|
| herbs | Herb Bundle | garden rows, alternating with berries (~1 in 3 yields) | a cook's and a healer's gift |
| honeycomb | Honeycomb | flower beds, rare (~1 in 5 yields) | the bees were always in the blooms; now they pay rent |

Client cost is the pouch/feed lines for two more stack counts (in
Inc 8's +2K). Notable caches may bundle one of the two beside their
seeds-and-acorn, at the cache's existing generosity. **Forage itself
gains no new type** — four sources (berry bush, wildflower patch, great
oak, coppice) already span the map; its breadth in this phase is visual
(Inc 7's fuller ready-states) and in the new uses above. Saying so
plainly, so the builder doesn't invent a fifth tile.

### 2.6 Totals

**24 new items: 14 weapons, 8 armors, 2 produce.** Gear appends:
`WEAPON_DEFS` 16 → 30, `ARMOR_DEFS` 10 → 18 — appended in the table
order above, client catalogs appended in the same order, indices
verified against a live pack rendering in the smoke route before
either item increment deploys.

---

# §3 — The playthrough route

### 3.1 Harness facts (all local, all existing)

- Playwright via `~/workspace/survival-game/tests/node_modules`
  (playwright-core), Chromium at
  `~/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome` — the
  same rig as `test/e2e/e2e.mjs` and `scripts/parade.mjs`.
- Entry is the real gate: CDP virtual authenticator
  (`WebAuthn.addVirtualAuthenticator`, ctap2, internal, resident key,
  **user verification on**, automatic presence) — the same ceremony a
  phone performs; no back doors, no seeded sessions.
- Server per leg-group, spawned like the journeys do (`node server.js`,
  env: `PORT`, `RP_ID: 'localhost'`, `ORIGIN`, `DB_PATH` under /tmp),
  with the game's own env knobs turned for the leg: `GROW_MS`,
  `PRODUCE_MS`, `WATER_SPAN_MS`, `WATER_ALL_SPAN_MS`, `PLANT_WATER_MS`,
  `ORCHARD_RIPEN_MS` (garden legs, minutes → seconds);
  `PRESENCE_LIGHT_MS`, `KILL_LIGHT_MS`, `DARK_TICK_MS` (darkness leg);
  `PULSE_INTERVAL_MS` / `PULSE_TIMEOUT_MS` (pulse leg — the
  pulseJourney's 2500 / 25000 is the proven pair). Where a leg needs a
  leveled or geared hero, stage it the way `phaseCJourney` already does
  (real play first; direct writes to the throwaway DB only to *stage*,
  never to *pass* — the distinction is the honesty of the whole loop).
- Movement: reuse `walkTo` / `planPath` / `joyWalkTo` from the E2E
  harness; hold keys ~70ms; pulse-and-poll positions, never fixed
  sleeps against the world.
- Screenshots land in `test/e2e/shots/` with the loop's prefix
  (`loop-<increment>-<leg>.png`), desktop 1560×1060 and one phone
  viewport (390×844, touch) per major leg.

### 3.2 The full route (run after the last increment; smoke form in §3.4)

**Leg 0 — The Gate.** Open `/`. *Screenshot:* the gate, desktop + phone.
*Functions:* the painting renders; name field, cloak swatches (12),
class cards (4) all respond; the disclaimer is legible (contrast is a
pinned test, keep it green). *Fun evidence:* the first-impression read —
does this page make a promise the rest must keep? Note the exact words
it earns.

**Leg 1 — Registration & entry.** Register "Loop Walker" (Gardener —
the pot must be earned by *someone* in this loop; a second hero below
covers Warden steel). Answer the pulse, dismiss the welcome card.
*Screenshot:* first sight of the green. *Functions:* entry lands on the
green; HUD, minimap, objective line all live; hero centered, always.
*Fun:* how many seconds from gate to walking? Friction before the first
delight gets named.

**Leg 2 — Town life.** Read the board (post a notice, read it back);
open the chest (take a seed, give one back, read the ledger line);
claim a plot on the ring; name the homestead. *Screenshots:* board,
chest, the named plot border. *Functions:* board round-trips; chest
counts move both ways with ledger entries; plot claims and the name
shows on the border. *Fun:* does the town feel like a place with people
in it, or a menu with grass? (Inc 7 is judged here.)

**Leg 3 — The garden, both waterings.** Plant the grid: a sapling with
elbow room, a crowded sapling, a garden row, flowers beside the row.
Water ONE square from the prompt; leave; return; water the WHOLE
garden from the panel button. With `PRODUCE_MS` short: harvest berries
from the brightened row (expect the fuller yield), blooms, and — tree
timer permitting — a golden acorn; gift produce at the chest. Register
a second hero (separate browser context + authenticator) who waters
the first hero's dry square as a neighbor. *Screenshots:* the planted
grid; wet vs dry colors; the produce note. *Functions:* square-precise
planting; spot drink lasts longer than the whole-garden drink (server
spans 24h/12h at real settings — verify the *ordering* under accelerated
spans); dry = paused, never dead; brightened row out-yields its plain
twin; neighbor watering registers. *Fun:* is tending a pleasure or a
chore list? The answer decides whether Inc 7's plant richness went far
enough.

**Leg 4 — Forage.** Gather all four: berry bush, wildflower patch,
great oak, coppice. Revisit one inside its regrow window (sparse
state), one after (full). *Screenshot:* a ready bush's berries, an
oak's fallen acorns. *Functions:* yields land in the pouch; ready-states
match the feed both ways. *Fun:* the walk between sources — is the
country interesting at walking speed? (Incs 1 + 7 judged here.)

**Leg 5 — Directional combat.** In the Commons/Wilds edge: face a
goblin, strike — front hit lands; circle behind a second, strike its
back — the blow whiffs (server arc law); take a wolf's bite from its
front (damage) and from behind it (no bite); then aggro a monster and
run for the town border — it stops at the line, loses the chase, drifts
home; stand in town and confirm nothing hostile crosses, ever. If the
staged Gardener has the Iron Pot by now (chest-gift path per the
redesign journey), land blows until a conk dazes. *Screenshots:*
mid-swing arc; the border stand-off. *Functions:* the three rulings —
directional, centered, sanctuary — hold under play, not just tests.
*Fun:* does facing make fights *better* (positioning, dancing) or
merely fussier? Name which.

**Leg 6 — The Darkness.** With darkness knobs accelerated: walk out of
the light; confirm the ring (5.5; 6.5 if the staged hero holds
Star-Sight); kill a monster and watch its ground stay lit on the kill
stamp; leave and return to remembered country (terrain only, dim);
plant a wild lamp (seed → wild planting inside cap and spacing),
water it, and stand in its held pool; let it thirst (accelerated span)
→ sleep, light gone, plant dormant; rewater → revive. *Screenshots:*
the three light states in-world; the lamp pool at night-country.
*Functions:* fog sends nothing from unseen tiles (no silhouettes, no
nameplates); the lamp's light is the plant's, not the hero's. *Fun:*
the walk home by lamplight is the game's signature moment — does it
*feel* like one after Inc 3? This leg is the cosmetic phase's final
exam.

**Leg 7 — A zone and its alpha.** Walk the Warrens road out (Vale
zones) to Old Grubjaw. Fight the alpha with the staged hero.
*Screenshot:* the aura at first sight; the kill. *Functions:* alpha
spawns at its lair, peace timer after the kill, drop table rolls
(standards; an exclusive is luck — its absence is not a failure, its
*possibility* is pinned by unit tests). *Fun:* buildup — lair dressing,
aura, scale — vs payoff. If the fight is a slog or a blink, say which
and how long it took.

**Leg 8 — The boon.** Earn or stage the last XP to level 2 (real play
first: kills, plantings, a gift — the loop prefers earning; staging is
the fallback and is confessed in the log). The panel offers the class
pair; choose; verify the effect in the world (e.g., Roadwise on a
path, Star-Sight's wider ring in Leg 6 country). *Functions:* the pair
offered is the class's own; the boon persists across a re-entry.
*Fun:* is the choice a real fork or a coin flip? Read both descriptions
aloud in the log.

**Leg 9 — A notable cache.** Walk to a Vale notable (Widow's Tower or
the Sunken Chapel), read the plaque, take the cache. *Functions:*
plaque text, cache contents (seeds + acorn, gear from the widened
`CACHE_GEAR` pool — any pool member passes; the pool itself is
unit-pinned), the Stone of the Promise read on the way if the route
passes (48,14): reading it changes *nothing* — the pinned law, verified
by standing there. *Fun:* was the walk worth it for story, not loot?

**Leg 10 — Pulses, including mid-fight.** On the pulse-config server
(2.5s interval): stand safe → the ceremony arrives on cadence; engage
a monster and keep blows fresh across a due time → **no dialog
mid-fight**; keep fighting past the deferral cap → the dialog arrives
anyway (the cap is law); go safe → the next pulse is prompt again.
*Functions:* deferral is server-judged (a client claiming danger is
ignored — unit-pinned; the leg verifies the lived behavior). *Fun:*
the pulse is the world's heartbeat tax — does the deferral make it
feel respected rather than interrupted?

**Leg 11 — Restart.** On a throwaway hero: Start over → one
are-you-sure → the same passkey lands in creation → remake (different
class) → enter fresh at level 1, plot released and claimable by the
second hero. *Functions:* credential survives byte-identical; the old
hero's rows are gone; the freed plot re-claims. *Fun:* does starting
over feel like a new life or a punishment? The copy gets read.

**Leg 12 — Delete.** On a second throwaway: Leaving for good → one
confirm → credential removed → the gate offers registration again;
re-register the same authenticator as a brand-new hero. *Functions:*
full sweep, no orphan rows (unit-pinned; the leg verifies the lived
round trip). *Fun:* an ending with dignity — the last copy a leaving
player reads.

### 3.3 The iteration protocol

Every leg produces three verdicts, recorded in the loop log
(`hidden_files/final-phase-loop-log.md`, kept by the player-agent):

- **LOOKS** — pass / thin / broken, against the era bar and the leg's
  screenshots. "Thin" = correct but poorer than the bar (flat ground,
  weightless figure, blocky light).
- **FUNCTIONS** — pass / fail, against the leg's stated pass condition
  only. A fail is a bug, full stop.
- **FUN** — a short honest paragraph: pacing, friction, delight, drag,
  with timestamps from the leg. No number, no score — prose Daniel can
  argue with.

On any non-pass:
1. **Functions fail** → fix before anything else, smallest change that
  makes the pass condition true; re-run the leg; if the fix touches a
  shipped increment, it ships as its own fix-increment under the full
  deploy discipline.
2. **Looks thin** → name the surface and the §1.1 quality it fails;
  improve within that increment's ledger line (or the loop reserve);
  re-shoot the parade sheet for that surface AND re-run the leg; a
  surface may be iterated at most twice per loop pass before the
  remainder is written up as a known-thin note for Daniel rather than
  burned tokens — his eye outranks the loop's.
3. **Fun drag** → diagnose before touching: is it pacing (timers),
  friction (clicks/steps), or emptiness (nothing to notice)? Fixes
  stay inside existing systems (a timer's value, a prompt's wording, a
  drop rate inside its band) — the loop may tune numbers, never add
  mechanics; anything bigger is written up for Daniel, not built.
4. Byte guardrail on every fix: re-measure `index.html`; the reserve
  is 10K (§1.4); a fix that would cross **262,144 stops the loop**
  and goes to Daniel.

### 3.4 Between increments: the smoke loop

After each increment deploys, before the next begins: parade sheets
for its surfaces (its checkpoint) + an abbreviated route — Leg 0
(gate), Leg 1 (entry), one town leg (2 or 3), one wild leg (5 or 6) —
on a fresh local instance, screenshots filed under the increment's
prefix. The smoke loop's job is regression and first-feel, not depth:
if it surfaces a FUNCTIONS fail, the protocol in §3.3 applies before
the next increment starts. Daniel's own look at the live increment
outranks the smoke loop; if he reports a problem, it jumps the queue.

### 3.5 When the loop may stop

The phase is done when **one full run of Legs 0–12, on the final
build, records LOOKS pass, FUNCTIONS pass, and a FUN log with no
unresolved drag item** — and the final size is inside the cap with the
reserve's spending accounted. Known-thin notes and fun observations
that remain are delivered to Daniel as the loop's honest remainder;
his hands on the live game are the verdict that outranks this loop,
as they have outranked every suite before it.

---

*Prepared as groundwork only — no code was changed in the writing of
this document. Sources: `public/index.html` (renderer, gate, UI),
`server.js` (gear/drop/forage tables, env knobs), `scripts/parade.mjs`,
`test/e2e/e2e.mjs`, `test/client-size.test.js`, all read Dec 31, 2026.*

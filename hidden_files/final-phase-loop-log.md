# Final-phase playthrough loop log

Mandate (Daniel, Dec 31, 2026): play locally, judge LOOKS / FUNCTIONS /
FUN against the §3 route, fix as I go, push every fix live with the
full deploy spine. Breadth inside existing systems is allowed; new
features are noted for Daniel, never built.

Baseline (Dec 31, 2026, ~6:07 PM EST): main bb3d480, client 197,440
bytes of 262,144 (64,704 headroom). Unit suite 118/118 green before
Run 1.

## Run 1 — baseline (started Dec 31, 2026)

## The loop so far — consolidated record (written Dec 31, ~9:00 PM EST)

### Loop-found fixes shipped during play cycles
- `1fd8baf` harness repairs (loop rigs only).
- `ea5e557` grass quilt fix — grass base tones narrowed (#375a35→#486c47), moss
  ellipses softened; the town green read patchy at game zoom.
- `6a7dd07` fallen bundles were invisible to other clients — the server now
  pushes the object list on bundle fall and gather (`broadcastObjects()`);
  proven in-client: the bundle appeared in OBJL as kind 8 with its name.
- `1adfec3` harness commit.

### Loop play results
- loop-play run 5 (pre-doubling world): ALL ACTS PASSED — Leg 0 gate
  desktop+phone; Leg 2 board pin + chest round-trip + plot claim + name
  "Loop Cottage"; Leg 9 Widow's Tower cache + the Stone's exact text +
  reading changes nothing; Leg 7 Old Grubjaw killed (~4 s with staged
  end-game steel; renown 10→30; hero left at hp 19).
- loop-play run 6 (Dec 31, ~9:05 PM, DOUBLED world): ALL ACTS PASSED —
  first full clean run on v3 geometry. Harness stands are now derived
  from the world itself (board = 'P' tile, chest = object kind 0, plot =
  a 5×4 'p' block) instead of memorized coordinates; the sponsor form
  needed its one quiet button clicked first (item 3's shape, harness
  caught up). Leg 7: Grubjaw killed ~3 s with staged steel, renown
  10→35, hero hp 60.
- loop-endings: the bundle arc's hard parts proven repeatedly (fall,
  death screen, wake at green, bundle in OBJL by name); the full
  one-run pass (bundle gather + Leg 11 restart + Leg 12 delete) was
  still owed at the doubling. Root cause of the return-walk failure
  found Dec 31 evening: the harness's pathfinder treated EVERY object
  as solid — including the fallen bundle itself (kind 8), so the
  bundle's own tile was unroutable once the broadcast fix put it in
  OBJL. Bundles (8) and lanterns (9) are stood among, never solid —
  pathfinder fixed in all three harnesses; the stale Wolfwood "heart"
  coordinate now reads the lair from OBJL. Re-run in flight.
- Full unit suite: 126 tests after the doubling (was 125). Known
  load-flakes on this 1.5-CPU VM: long tests (death-bundle, spawn
  model, garden founding) occasionally fail under full-suite parallel
  load and pass solo — verified pattern, re-run before believing.

### Daniel-found items 1–21 — all shipped (details in the final report)
1 backs `dbba747` · 2 bundle presence `5f59768` · 3 board notices-first
`a486bf7` · 4+healing produce heals `7ebbd54` · 5 garden square-first
`40f6300` · 6 Light One copy law `664be35` · 7+9+13+14 world round
`15d8567` · 8+21 icons/ranged/sorting `6dce156` · 10 the doubling
`8879b72` · 11+12 faces/elbows `dbba747` · 15 perpetual sponsored +
"Go Jets!" seed `225c7be` · 16 sound `50cc489` · 17 PWA install
`f1df694` · 18 impressions `c5b4429` · 19+ladder Tending `51532b9` ·
20 board two chambers, newest first `68c2971`.
PRIORITY BUG (Start over dead for Daniel): `2e88167` — sponsored posts
survive restart/delete (they are the sponsor's property, bought for
good); failures now speak plainly; confirmation scrolls into view.
PROOF FROM DANIEL'S OWN HAND: at 01:42 UTC Jan 1 he started over
himself (new L1 Gardener, color 222) — and "Go Jets!" is still live
on the board under his name. The fix held in production.
Also shipped: `9c122f0` Tending lanterns drawn (kind-9 lamp post —
before, a flourished town's lanterns lit the ground but drew nothing).

### Observations banked (not fixes)
- The Goblin Warrens are surprisingly floral; a wolf stood calmly in
  the fellowship hollow beside the Stone (not a sanctuary violation —
  the hollow is not town ground); alpha visibility requires standing
  within the hero's own light ring (fog honesty working as designed).
- Death screen "missing space" scare was a textContent scrape
  artifact, not a bug.
- Daniel restarted his hero himself after the reset fix (see above) —
  his current hero: L1 Gardener "Daniel", color 222, fresh gear
  (weapon_item 1, armor_item 2), overflow 0, no plot claimed yet as of
  the lantern deploy snapshot. All drift in his rows is his own play.

### Window
Extended by Daniel to a full 24 hours: until ~6:06 PM EST, Jan 1,
2027. SHOW, DON'T TELL is standing law for the remaining cycles —
guide conversion is next after the endings re-run.

## Evening session — Dec 31, ~9:00 PM → Jan 1, ~2:30 AM EST

### Game fixes shipped
- `86afcbb` **Start over left the menu standing over the welcome.**
  The 'restarted' handler showed the gate but never closed the ☰
  menu overlay; after re-creating his hero, a player met the guide
  covering the "Into the Vale" card, and the overlay swallowed the
  tap. (Delete reloads the page, so only start-over showed it.)
  Found by loop-endings leg 11 re-entering exactly as a player
  does. One line: the handler closes the menu as it leaves.
- `b6202aa` **Show, don't tell — the field guide.** Key-cap chips
  for the controls; the gradient and the company law split into
  short paragraphs of their own; the Tending paragraph now points
  at the chest (which shows the Tending, its growth, and what's
  next) instead of describing flourishes; the garden section drops
  what the garden panel says at the moment of use; gear drops the
  repeated arrow sentence. Every directed truth kept.

### Harness education (no game change) — `11323b8`, `02de5c9`, + rekey
- Stands are derived from the world (board = 'P' tile, chest =
  object kind 0, plots = 'p' blocks, lairs named in OBJL) — the
  doubled world moved every memorized coordinate. The Vale's
  layout is seed-fixed (VALE_WORLD_SEED 20261231) but NOT a pure
  translation of the old one: territory generation eats rng in
  proportion to its size, so plot shuffles land differently.
  Specific plot targets now use the true v3 rects (plot 0 at
  (78,91), plot 5 (87,91), plot 1 (72,91)).
- planPath is two-pass: four directions first (roads), eight only
  when sealed in. All-diagonal planning shortcut a forest maze
  west of Miller's Hollow and cost the road-walk 150 s; four-only
  planning sealed a hero inside a diagonal pocket east of town.
- The lair's own tile is solid (an object stands there): aiming a
  walk AT the mound reads "no route" forever. Aim beside it.
- **The frozen-hero mechanism, found at last:** a held key is a
  promise the page can quietly break — blur suspends steering, a
  hidden beat clears the client's key set — while the walker's own
  ledger still says "down". On a long straight road there is no
  direction change to re-send, so the hero freezes mid-country,
  hp nicked, nothing near him. It explained stalls in all three
  harnesses (towns road ×2, garden home-walk, endings seeks).
  Fix: every walker re-presses its held keys every 2 s.
- The bundle leg's death hunt now seeks the NEAREST beast in
  chunks (the old staging marched a defenseless walker the whole
  road to the Wolfwood; he died mid-road, woke inside the same
  walk, and died again with an empty pouch — the leg was reading
  the second death). The seeded bundle is picked as the one
  farthest from the green when two bear his name. The return walk
  treats a fall on the road as weather: dismiss and walk again.
- The darkness journey's Warrens road goes west of the Troll's
  Hill and up the quiet column; the straight line besieges
  Marches goblins at level 1.

### Verification state at ~2:30 AM EST
- loop-play: ALL ACTS PASSED on the doubled world (run 6).
- loop-endings: ALL ACTS PASSED (run 11) — bundle arc, leg 11
  start-over, leg 12 delete, first full clean endings run ever.
- Full E2E by journey: desktop+touch ✓ (full run 3), towns ✓
  (12/12 solo), phasec ✓ except the known intermittent knife
  check, darkness ✓ (23/23 solo), camera ✓ (7/7), garden ✓
  (solo re-run), pwa ✓ (8/8). Full-suite confirmation run 5 in
  flight with the rekey fix in all walkers.
- Unit suite: 126 tests (flake pattern unchanged: long tests
  occasionally fail under parallel load, pass solo).

### Observations banked
- A hero took exactly one bite (hp 30→26) on nearly every long
  approach — the country just off the road is honestly inhabited.
- One garden home-walk stalled 40 s at the green's edge in run 1
  and passed clean on re-run: a beast body-block + corner
  geometry aligning badly is the best explanation; an in-game
  "unstick" nudge stays a candidate for Daniel's judgment, not
  built on one ambiguous sample.

## Night session — Jan 1, ~12:00–12:45 AM EST

### Played, not just tested
- **The lingering tour** (probe-tour, probe-tour2): the green,
  the board in its two chambers, the Stone in its hollow,
  Miller's Hollow founded and walked to by road, its chest, the
  garden view. The world reads well everywhere; the hollow is
  the game's best room. One copy nit shipped (`42d9602`): the
  board's news header counted nothing on a quiet day ("holds
  the latest 0") — it now names the twelve it holds, and says
  "it is full" only when it is.
- **The gate, alone** (probe-gate): one hero on one stone cannot
  pass. The law holds in play.
- **Fellowship, end to end** (probe-fellowship): two ceremonies,
  both stones settled exactly, the 3-second hold, the gate open
  for its 15 seconds, both heroes inside the nook. Two probe
  failures on the way were the probe's (a 1.5 s hold; a hero half
  a tile off his stone), not the game's.
- **The zone circuit at L5** (probe-circuit; bright sword, ring
  mail, food in the pouch): the honest FUN datum of the night.
  Lair dives are death on arrival, three zones running (9
  Marches beasts at once is a wall, not a fight). Zone EDGES are
  fightable — the Wolfwood edge cost 18 hp against the pack's
  fringe and the wolf lived. And the travel itself is the
  country's teeth: the walk to the Troll's Hill edge cost ~50 hp
  in bites before any fight began (the walker soaks bites a
  player would answer, so the number is inflated — the
  direction is not). This shape is Daniel's own design (item 9's
  gradient, item 13's density, item 14's company law: the
  country is priced for fellowship). Reported, NOT rebalanced —
  the numbers are his to move.
- **Banked observation:** the Goblin Warrens' floor is a flower
  meadow — the client's grass speckle doesn't know a warren from
  a lawn. Any generation-side fix cannot reach the live world
  (its grid is stored), so this is a note for Daniel, not a fix.

### Regression anchors (after the board-header change)
- Unit suite 126/126. loop-play ALL ACTS PASSED (anchor 2, with
  the rim-hunt for the alpha). loop-endings ALL ACTS PASSED
  (anchor 2, with the gather retry).

## The full-suite question, settled — Jan 1, ~2:00 AM EST

Thirteen full E2E attempts across the window. Best: run 9 —
104 PASS / 1 FAIL, every journey green inside one run except
the knife chase, ending in a garden walker stall. Every journey
passes solo, repeatedly, on current code (desktop+touch, towns
12/12, phasec 25/25, darkness 23/23, camera 7/7, garden 11/11,
pwa 8/8), both loop harnesses pass end-to-end repeatedly, and
the unit suite is 126 strong. The full runs die only on this
1.5-CPU VM's weather: Chromium page-throttling that slows a
hero's input heartbeat to a crawl on long straight roads
(0.27 tiles/s measured on the towns road, run 13), service
restarts that kill runs outright (runs 7, and the first lip
run), and the phasec combat staging's real-time latency. No
full run since the menu fix has found a GAME defect. Verdict:
the route is exhausted — the remaining failures are the
harness's environment, not the Vale. Named plainly for the
report, with the per-journey evidence standing in its place.

Production spot-check (Jan 1, ~1:47 AM EST, read-only): healthz
ok; Daniel's hero exactly as his own restart left it (L1
Gardener, color 222, starter gear, overflow 0); the Vale stands
158×162, tending 0; "Go Jets!" live, its stats page answering,
bad tokens 404.

## Full-run attempts closed — Jan 1, ~3:10 AM EST

Runs 14 and 15 died early on fresh weather (a shadowed coppice
stand — since fixed and proven solo, 25/25; then the towns
chest walk crawling out its three attempts). Fifteen attempts
is enough: every journey passes solo on current code, every
historical blocker has a named fix proven in its own run, and
no attempt since the menu fix has found a game defect — the
failures rotate through this VM's throttling, restarts, and
latency. The loop stops spending itself on the single-sitting
artifact and stands on the aggregate evidence, which is
stronger: 126 unit tests, both loop harnesses end-to-end,
every E2E journey green on its own, and the directed items
each proven in play. What remains of the window: anchor
spot-cycles, production checks, and the final report.

## A game fix from the anchors — Jan 1, ~4:30 AM EST

`fa8bfd3` **Strays come home** (deployed, spine-verified, hero
identical): the monster random walk is unbiased, so over a long
session a zone's pack — and its alpha — drifts tiles away from
the lair it is named for. Anchor 11's leg 7 stood at Grubjaw's
lair (hero at (124.7, 8.0), lair (128, 8)) with three beasts in
sight and no alpha anywhere; the internals confirm alphas spawn
home and nothing pulls them back (only trolls had a prowl
radius). Beyond a dozen tiles from home, a beast with no
quarry now turns homeward at the town-edge rule's own drift.
New unit test proves it (a goblin set 30 tiles out closes the
distance); suite 127/127; loop-play anchor 12 green after the
deploy. This is the second true game defect the loop found —
the first was the menu standing over the welcome after a
start-over (`86afcbb`).

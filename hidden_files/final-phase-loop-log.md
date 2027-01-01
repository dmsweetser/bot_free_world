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

## Item 26 — per-device honesty (Daniel-directed) — Jan 1, ~5:26 AM EST

`ecf597f` shipped and spine-verified: every "distinct humans"
claim in the ad pipeline now says the truth — passkeys live per
device, so a reader is counted once per device per day, and the
same person on phone and laptop counts as two. Sponsor stats
view, /sponsor (before and after payment), the author console,
/privacy (dated January 1, 2027), and the gate's own copy ("Your
passkey lives on this device… another device means another
registration and another hero"; the standing stones now ask for
"two heroes"). No mechanic changed — counting stays per hero
per day. Hero identical across the deploy modulo his own play
(xp 5→8, renown 155→158 in the window).

## Items 27+30+31+32 — one interlocking batch — Jan 1, ~5:50 AM EST

`80ab16b` shipped and spine-verified (backup
bot_free_world.db.loop-20270101-104321 holds Daniel whole;
hero identical across the deploy modulo his own concurrent
play: xp 25→34, renown 175→184 — he was gardening throughout).

- **Item 27 (pick, name, clear):** Use on a free own-plot square
  opens the garden view ON that square; nothing plants until he
  picks in the chooser (item 23's pouch-follow auto-pick is
  retired). Plantings are named everywhere — a 'garden' planting
  is a **berry row** in the sheet's per-square tags (name + stage
  ride with the square), in Look text, prompts, and the author's
  view. Clear lives in the garden view on his own planted
  squares: the button's face says "the seed is lost" (the rule
  chosen: lost), and the deed takes two taps.
- **Item 30 (place-actions out of the pack):** removed from the
  drawer — Water whole garden, Tend the garden, Release wild
  planting, the Notice board button (his addendum), home naming,
  and the seed preselect row. Water-all and home naming live in
  the garden view; release is the Use offer standing on his own
  contented wild planting; the board lives at its post. The
  server 'waterall' message died with the drawer button.
- **Item 31 (bushes bear berries):** a berry bush yields the
  'berries' produce — eat +4, or plant it: a berry grows a berry
  row (chooser lists berries with counts). Garden seeds remain,
  honestly sourced as goblin loot. **The "basket of berries" was
  the berries item's own display name** — its only path was a
  garden-row yield (2-in-3 vs herbs, after days of growing):
  effectively undiscoverable. The bush now hands it over
  directly. Seed-economy audit: acorns←oaks, flower seeds←
  patches, berries←bushes/own rows, garden seeds←goblin loot,
  shafts←coppice — nothing ex nihilo.
- **Item 32 (tips panel removed):** the "Next:…" carousel is
  deleted whole. Teaching is a one-time gold pulse on the option
  itself at the moment it first matters — plant, water, harvest,
  chest, board, forage, eat-when-hurt (pack button, then the Eat
  button), first darkness (one quiet note) — remembered on the
  device only (localStorage, the sound toggle's precedent; no
  server storage, no new /privacy surface). Deliberately
  unhinted: Strike/combat, boon choices, Tending, sponsoring,
  wild planting, gifting — discoverable by play or the guide.

Proof: unit suite green modulo the two known load-timing flakes
(death-bundle, strays — both pass solo); probe-batch2732.mjs
16/16 in a real browser (chooser focus, no auto-plant, named
square, two-tap clear with the seed lost, drawer absences, hint
persistence across reload). Client 234,232 of the 262,144 cap.
One build note: a parallel-edit race briefly ate the FORAGE
block edit mid-build; caught by the suite, re-applied, and the
lesson stands — same-file edits go sequentially.

## Item 33 — the passkey spinner (Daniel-directed) — Jan 1, ~6:55 AM EST

`cd10481` shipped and spine-verified (backup
bot_free_world.db.loop-20270101-104656). While any WebAuthn
ceremony is in flight — register, enter, recreate — its button
wears a flat cutout ring over a quieted label (no layout shift),
is disabled, and a gate-wide guard means a double-tap starts
exactly one ceremony (probe-spinner counts device calls: 1).
Failures hand the button back with plain words ("The passkey
prompt closed before it finished — nothing was signed…"). The
pulse's answer carries its spinner on the note itself, which no
longer fades mid-ceremony (probe-pulse-spin). Daniel's hero
identical across the deploy modulo his own play — xp 34→96,
renown 184→246 in the hour: he is playing hard this morning.

## Items 28+34+35 — elbows round two, deed spinners, release-is-gone — Jan 1, ~7:05 AM EST

`72d18e7` (item 28) + `97f5c4b` (items 34+35) shipped together,
spine-verified (backup bot_free_world.db.loop-20270101-1059xx;
served == local; neighbors green — note MyCashDot's SW is 'v65'
now: Daniel shipped his own patch this morning; the neighbor
check reads health, not the pinned version).

- **Item 28:** the front arm's diagnosis, from the frames: every
  paper shape wears a pEdge outline except the arms (bare pLine
  strokes in the shirt's own green), so from the front they
  melted into the torso and only the elbow dot showed — on the
  belly, like a button. Fix: segments wear the edge now, and the
  front elbow is PLACED outside the silhouette (rest −16.4u out
  13.4u; wind-up cocked out/up beside the shoulder; drive
  through to the shoulder–hand line). Hand endpoints unchanged.
  Frames before/after in test/e2e/shots (elbows-r2before-*,
  elbows-r2after-*) — Daniel's eye is the verdict.
- **Item 34:** garden deeds spin their control + the square
  while in flight; all deed controls refuse repeat taps; 6s
  watchdog speaks plainly. probe-plotslow 7/7 (slowed WS:
  double-tap = one deed, one planting, one berry).
- **Item 35:** release removes the wild planting entirely
  (was: orphaned in place). Label: 'Release your wild <name> —
  it will be gone for good'; two-Use arm, like clearing.
  probe-release 8/8 including the thirst order (a fresh planting
  asks for water first; then the release stands).

**Daniel restarted his hero himself at 5:53 AM EST** (created
10:53:57 UTC, plot 16 re-claimed 10:54:18, starter gear, 'Go
Jets!' survived the sweep as designed). The deploy crossed the
restart cleanly; his xp dip 18→11 across the window is his
level-2 threshold spent into a pending boon choice
(pending_levels 0→1) — his to choose in the panel.

## Items 36+37 — the pack scrolls; a tap away closes the panel — Jan 1, 2027

`0d9097e` shipped and spine-verified.

- **Item 36:** the drawer is now a flex column — header (title
  row, facts line, xp bar, boon box) steady; everything below
  lives in #drawerScroll (overflow-y auto, touch pan-y,
  momentum, overscroll contained, gold top rule, styled
  scrollbar, full 100dvh height). Honest note: in Chromium the
  old drawer scrolled fine by wheel and touch — the restructure
  follows Daniel's prescription structurally regardless of the
  unreproduced phone quirk. probe-packscroll 10/10 with a
  deliberately over-full pack at phone size: every row
  reachable, header unmoved.
- **Item 37:** there is no full-screen map overlay in the build
  — only the 128px minimap; the panel opened from the map
  corner ("☰ The Vale") is the surface with an explicit close
  to keep, and the only reading under which every clause of
  the item holds. A capture-phase pointerdown outside it now
  closes it and swallows the tap (hero verified unmoved); it
  yields while a higher overlay (menu/board/chest/garden/
  death/start) is up; ✕ and the panel button keep their ways.

## Item 38 — enemy density for the doubled country — Jan 1, 2027

`bcf24e5` shipped and spine-verified. The doubling quadrupled
the land (~6,399 → 25,596 tiles) and no count had moved.
Raised inside the reconciled model (band scaling, company rule
zoneTarget, sanctuary absolute, alphas singular, no spawns on
roads/town/plots/Commons):

- Open country: goblin 18→76, wolf 11→46, spider 10→42, cave
  troll stays 2 (nook keepers, placed by hand).
- Vale zones: Goblin Warrens 10→17 (299 tiles), Wolfwood 9→13
  (322), Hollow Webs 9→15 (345), Troll's Hill 4→9 (~650 —
  lair country kept thinner).
- Town zone templates scaled ~1.7× (Howling Pines {1:10,2:8},
  Bramble Deep {0:15,2:7}, Sunken Fen {2:13,0:7}, Crowhaunt
  Wood {1:8,0:10}, Ashen Hollow {0:13,2:8}, Thornbrake
  {0:10,1:8}); topUpMonsters bonus [8,5,4,0]→[32,20,18,0]
  per extra town.

Fresh boot verified: 222 total bodies (164 open roaming + 54
zoned + 4 alphas) vs ~77 before. Open-country density: 1 per
~624 tiles → 1 per ~154; pre-doubling was 1 per ~156 —
restored, and a touch more. Spawn-model test re-pinned
(Warrens 17; two heroes raise toward 26).

## Item 29 — the river, round two — Jan 1, 2027

`1a31a3a` shipped and spine-verified. The gate-art river head
moved from (548,84) — above the far-hills ridge, spearing into
the sky — to enter from the right edge ON the ground line:
riverPts [[652,116],[598,124],[536,133],[480,139],[452,162],
[434,192]], sand widths [6,8,11,14,19,25], water
[3,4.5,7,10,15,21]; the bridge crossing at (480,139) is
unchanged, the foreground widening kept, sparkles generalized
to all segments, wolf eyes shifted left to the bank. Frames:
gateart-desktop.png (before) vs gateart-r2-desktop.png /
gateart-r2-phone.png (after). Daniel's eye is the verdict.

## Item 39 — the chosen garden square wears a frame — Jan 1, 2027

`95a74c7` shipped and spine-verified (backup
bot_free_world.db.loop-20270101-110603; hero rows byte-
identical across the deploy; served == local at 243,549
bytes; neighbors green, MyCashDot SW 'v65'). Before: .gsq.sel
was a 2px gold outline that vanished at a glance, worse on
phone. Now: 3px gold frame, cream inner line, a gentle 1.7s
breathing halo (the kit's pulse language), and a gold corner
tab — all on the square's edge, so the plant it frames is
never covered. Before/after frames at desktop and phone:
gardensel-before-* / gardensel-after-* in test/e2e/shots.

## Item 40 — HOLD (Daniel, Jan 1, 2027, ~6:04 AM EST)

Randomized dungeons, as directed, then HELD at Daniel's word
minutes later: "hold on, I'm chewing on this." No design doc,
no code, no world-gen was started.

**Update, Jan 1, 2027, ~6:11 AM EST:** Daniel set the item
aside — "Forget about dungeons for now." It is parked, full
stop: no work of any kind, and in the final reckoning it is
listed only as set aside at his word — not as an open item or
a judgment call awaiting him. It does not resurface unless
Daniel reopens it himself.

## Jan 1, 2027, morning–midday — the second half of the loop

- **Chest pack-truth fix (found by playing)** — e766a88. Giving
  produce to a chest (or taking it) never refreshed the pack's
  own telling, because chestGive/chestTake skipped sendInv and
  produce lives only in the inv feed. Both deeds now refresh.
  Guard test fails on the old code, passes with the fix.
- **Item 41 — faces, thicker ink** — bad4702. Brows and the
  fighting mouth 1.15u→1.6u, resting smile 0.95u→1.4u, pupils
  1.15u→1.35u. Before/after parade frames at desktop and phone;
  Daniel's eye is the verdict.
- **Item 44 — production cleanup** (no code). Identification
  rule, verified against the code first: plantings with
  plot_id = -1 AND planter_id IS NULL are released-but-persisted
  (the pre-35 release orphaned in place; the hero restart sweep
  leaves the same shape; a still-tended wild planting always
  carries its planter's id). Backup
  bot_free_world.db.loop-20270101-113423 first (hero verified
  inside). Production held 12 plantings: Daniel's 10 on plot 16
  + 2 wild orphans (a 'garden' at 54,96 and 'flowers' at 48,25).
  Deleted exactly those 2 with the app stopped ~15s; 0 orphans
  after; hero rows unchanged (only his own movement between
  captures — he was playing).
- **Item 42 — the 500-hero perf test** — fd12731 + b3affd3.
  Full report: hidden_files/item42-perf-report.md. The game
  does NOT die at 500 (0 dropped sockets, 0 pulse deaths); it
  bends on one core. Fix #1: homesteads ride the feed on change
  (73% of every state message, resent 10×/s — bandwidth halved).
  Fix #2: AOI bucketing, measured neutral, kept. Fix #3, from a
  CPU profile: forage rows/cells built once per rebuild (they
  were rebuilt whole-world every tick, and every hero's prompt
  scanned every node — a third of all CPU), town-ground keys
  made integers. Full 10 Hz now holds to ~150 heroes; 500 runs
  at 2.8 msg/s (was 1.45). Unfixed, named: town founding's ~0.4s
  grid copy; the single-process tick itself past ~300.
- **Item 43 — watering, readable** — b3affd3. The rule, as the
  code always had it: growth accrues only while a plant has
  drink; a deep drink is 24h and REPLACES (never stacks); the
  whole-garden drink is 12h with max semantics; isThirsty is
  <12h. None of that was visible. Now: feed carries hours of
  drink left; squares read by depth in words; the Water buttons
  say on their faces when a drink is full and how many squares
  will actually drink; wet squares wear damp earth in sheet and
  world. Probe-water 18/18, before/after frames.
- **Item 45 — the Heal button** — b3affd3. Above Strike, only
  when hurt and stocked; names its item with its heal; eats
  least valuable first (berries +4, honeycomb +8, herb bundle
  +12) through the server's own eat path. Probe-heal: real
  wound, real +4, exact pouch count.
- **Item 46 — graceful updates** — b3affd3. POST
  /internal/update, credential from the environment, 404 to
  everyone else: the world freezes, pulses and resume bridges
  stretch five minutes, positions save, heroes are told the
  Vale is being renewed; clients whose world goes quiet reload
  and land where they stood. Probe-update all-pass; ~11s
  door-to-door with a 5s stand-in build. UPDATE_TOKEN placed in
  the droplet .env by the loop at Daniel's direction (.env md5
  now bd5e2d5d8f8e6a96c23c101c5ed96a3d). Every deploy from the
  NEXT one on begins with the trigger.
- **Item 47 — the name fence** — b3affd3. Filter at register,
  recreate, and the sponsor byline: profanity/slurs/blasphemy
  refused with kind words; leet/spacing/camel tolerant;
  whole-word only (Cassandra, Dickens, Scunthorpe, Godfrey
  pass); reverence names refused on the whole name. Flag path:
  tap a hero → their card → two-tap flag → /author, where the
  author's (fenced) rename is the only remedy; flags resolve;
  live names update in place. /privacy line added.
  namefence.test.js 2/2, probe-namecard 9/9. Retroactive check
  over production: one hero, "Daniel" — passes; nobody renamed.
- **COMMONS_D flake, root-caused** — b3affd3. The doubling
  widened the Commons (COMMONS_D 15→21 in 8879b72); the garden
  territory test kept the old bound. The test now imports the
  server's own constant. 4/4 solo passes; the pristine tree
  failed it 2 of 3 runs before the fix.
- Batch deploy b3affd3 (bootstrap — the courtesy cannot
  announce itself before it exists): backup
  bot_free_world.db.loop-20270101-125428, hero byte-identical,
  served == local (253,681 bytes), neighbors green.
- **Item 48 stage A — varieties & terroir** — 0492f6e. 192
  parametric varieties (60 blueberry sorts incl. Duke,
  Bluecrop, Patriot, Jersey, Elliott, Chandler, Reka,
  Northland + half-highs + Wild Lowbush; 60 oaks; 72 flowers),
  dealt by the ground's terroir; grown berry rows bear BLUE
  fruit. First deploy under the item-46 courtesy (answered 200).
- **Item 49 — Share the Vale** — ce27543. As amended: no bot
  line in the share material. Card = Daniel's picture (angry
  Gardener conking a troll, CONK!), og/Twitter meta, share in
  the menu and on the gate, clipboard fallback, NOTHING stored
  and nothing earned by sharing. probe-share 13/13.
- **Item 48 stage B — cuttings & provenance** — 26e959a.
  Grown plantings leave a cutting (moved to Clear by item 71);
  cuttings flow through the chest with the giver's name;
  planting one grows its variety anywhere, gift_from kept;
  death spill keeps cuttings + provenance. giving.test 2/2.
  Suite 141/141.
- **Item 50 — garden square text** — 7cfb7e9. The square's
  aspect-ratio box clipped variety text (worst case needed
  189px, got 62); squares now grow, facts stand on their own
  lines. probe-gardentext before/after at phone + desktop.
- **Items 52+53 — planting truth** — caadb52. The plot cap
  was 12 against 20 visible squares (Daniel's live plot sat
  at exactly 12); cap is 20 now. Wild planting followed a
  keyboard-only 'hand' a phone couldn't change; the pack's
  seed line became a tappable selector (retired by item 65's
  chooser).
- **Item 51 — combat geometry** — 38f79cc. Hero reach +0.25
  and cone ±70°; beast bite 1.3→1.05; point-blank (≤0.55)
  counts both ways. combat-geometry 12/12 with the camera test.
- **Cap raise + item 54** — 1a74e25. Daniel raised the client
  cap 262,144 → 524,288 bytes. 'Plant a row' was the berry
  bush's old name; it is 'a blueberry bush' everywhere now.
- **Item 55 — giving, not stealing** — f399cc8. Fallen bundles
  belong to their owner alone (offer + server guard +
  privacy); another's garden was already un-harvestable —
  proven by the new test/ownership.test.js.
- **Item 59 + amendment — the slim HUD, pack absorbed** —
  064d78a. Top-left rests as hearts + ⋯; the panel behind it
  holds info above and the pack below (item 36's scroll and
  item 37's tap-away kept). probe-hud 14/14.
- **Items 62+63 — hit feedback; the first bow is a road** —
  3210590. Red edge-flare + synthesized hurt sound, coalesced
  within 300ms (probe-hurt: 3 drops, 3 alerts, flare caught
  mid-burn). Bow audit: ~19%/cache before; a bowless hero's
  cache gear is now ranged outright (35%/cache, ~2.9 expected)
  — test/bow-road guard-verified.
- **Items 64+65+66+67 — tree fruit, wild chooser, gathering
  legibility, Strike** — ff1be47. The silent orchard tick is a
  deed now; planted trees shake down per hero (20 min rest;
  orchard 15 min shared). Wild planting opens the chooser;
  the hand is retired. Every gather verb names its one
  source; readiness is drawn. Strike 64→94px, the cluster's
  biggest target.
- **Item 68 — the bow grant (production, no code)** — every
  bowless hero received a Short Bow: exactly 1 granted
  (Daniel; his 84 arrows were waiting). LittlePilgrim already
  held a sling. Verified backup before; only change = gear
  row 20.
- **Item 60 — boon technicals** — 304051c. specOfBoon speaks
  plain figures at the choice, in the panel, and in the guide
  (GET /boons). THE AUDIT: of 72 boons, 33 working, 8 mixed,
  31 fully silent; six fx keys (deter, forage, orchard, lore,
  chest, placexp) are read by nothing. Daniel's Green Fingers,
  Bumper Harvest, and the-orchard-provides were among the
  silent; seed-sense mixed (luck works). Nothing re-tuned.
- **Item 61 — the ladder to 50** — c7e002c. Rungs 1–9
  unchanged; then ~+4%/rung (137,594 standing to 50); stat
  taper; 320 new boons born honest (wired keys only); the
  Tending opens at 50.
- **Item 57 — golden acorns** — 1304a45. The truth first: one
  use existed (the chest) and nothing said so. Now plantable
  (a golden oak: permanent landmark, gold crown, flag bit 64),
  giftable as ever, never money; the pack teaches on its face.
  test/golden 2/2.
- **Item 69 — silent boons REMOVED** — 15053dc. Daniel's
  ruling on the item-60 audit: the 31 silent boons are gone
  (not replaced); nine rungs stand bare and say so ('Take the
  level'); thirteen hold one option; the eight mixed boons
  shed their dead keys (behavior provably unchanged). NOTE:
  this commit used git add -A and swept the loop's session
  bookkeeping (batch captures, logs) into the public repo —
  same file kinds the predecessor already tracked there; no
  secrets (credential ids + game state only). Explicit adds
  only, ever since.
- **Item 70 — boons compact in the panel** — b242655. Short
  technical lines, a bounded 104px scrolling box; panel
  content 743px → 298px with twelve boons staged. Full specs
  keep their homes (choice, guide).
- **Item 71 — harvest gathers, the plant stands** — a9ca812.
  The final harvest is abolished: Harvest yields the season's
  produce on the 8h rhythm and the plant bears again; the
  cutting moved to Clear; 'for good' copy swept (the exhibit
  label now reads 'Harvest this square — gather its produce;
  the plant stays'); golden oaks may be gathered FROM, never
  felled.
- **Item 72 — elbows round three** — 54ac0be. The jointed arm
  retired (it rendered as spiral knobs); arms are one tapered
  paper strip now, poses and hands unchanged. Daniel's eye is
  the verdict.
- **Item 56 — minimap truth** — 2f6f724. Remembered ground
  dimmed (alpha .55→.86) so only true light reads bright;
  YOU are a gold pulsing disc; others stay small pale squares.
- **Item 58 — the leaf stream** — 61bae7e. It meant nothing
  (no wind mechanic exists); shrunk to a waft: drift
  0.22→0.05 tiles/s, six faint leaves, fireflies kept.
- **Item 48 stage C — care traces + light pools** — 9f8068e.
  Watering another's planting leaves a signed note the keeper
  hears on entering ('Neighbor watered your Duke blueberries
  while you were away'), deduped, told once; /privacy line
  shipped with it. Heroes within 4 tiles pool light: +35% per
  friend, capped at two (5.5→7.4→9.4). test/together 2/2.
  Item 48 is complete: A varieties, B cuttings, C care+light.
- **Loop-play harness: panel-aware boon choices** — 28842d0
  (test-only, no deploy). Full run green on the final build:
  LOOP PLAY: all acts passed — including taking a bare rung's
  level through the new panel.
- **Items 73+74+75** — 0bfa762 / e55cc8d / 213d717, one
  deploy. 74: no harvest when there's nothing to harvest
  (garden gates match the server's own test; the rest of the
  gather family already complied). 73: character and pack are
  two separate cards inside the ⋯. 75: back-view arms placed
  outside the silhouette (hands ±13.2u, elbows ±15.2u, swing
  cocked out beside the head) — the front's medicine, applied
  to the back. NOTE: this deploy's first command was
  malformed (git archive generated on the wrong side of the
  ssh pipe); the courtesy freeze held the world safely while
  the corrected command completed the deploy — the freeze
  window ran minutes longer than usual, by the loop's error,
  and no hero data moved (batchAD captures identical).
- **Final state**: HEAD 213d717, served == local (276,030
  bytes of the 524,288 cap), healthz ok, neighbors green.
  Final suite: 158 tests, 156 pass — the two failures are the
  known flake family (death-bundle timing; strays-come-home),
  both solo-green repeatedly today. Final loop-play: all acts
  passed.

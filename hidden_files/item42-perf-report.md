# Item 42 — the 500-hero perf test (Daniel, Jan 1, 2027)

**The question:** try to kill the game with 500 players.
**The answer: it does not die.** At 500 concurrent heroes — 21 towns, 504 plots,
a world of 537,516 tiles — the server never crashed, never dropped a socket,
never lost a presence pulse (0 closed, 0 pulse deaths across every run). It
*bends*: one CPU core saturates and the state feed slows. Fixes shipped along
the way (Daniel: "you can fix as you go") roughly **doubled** the population
the game carries at full speed.

## How it was driven

Local instance only, as always. `test/perf/seed.js` registers 500 heroes
(Perf001–Perf500) through the real WebAuthn path (~9 ms per registration),
founding 21 towns. `test/perf/load.js` then connects them over real sockets
in stages (50 → 150 → 300 → 500), all moving, fighting, and answering
presence pulses on a 45-second cycle. All 500 were truly concurrent at the
top stage — not waves.

## The numbers (canary p50 = the tick's heartbeat; 100 ms is perfect)

| Heroes | Before any fix | After fix #1 (homesteads) | After fix #3 (forage) |
|---|---|---|---|
| 50 | — | p50 100 ms · 10.2 msg/s · CPU 65% | p50 100 ms · 10.1 msg/s · CPU 34% |
| 150 | — | p50 159 ms · 6.4 msg/s | **p50 100 ms · 9.3 msg/s · CPU 85%** |
| 300 | — | p50 357 ms · 3.1 msg/s | **p50 182 ms · 5.6 msg/s** |
| 500 | p50 ~756 ms · 1.45 msg/s (run 4 baseline at fix #1) | — | **p50 438 ms · 2.8 msg/s · 0 deaths** |

Memory stayed boring throughout: ~305 MB at 500 heroes. The database never
contended. Registration is cheap. The bend is pure single-core CPU.

## What the fixes were

1. **Homesteads rode every tick (fix #1, fd12731).** The state message was
   ~15 KB, of which the homestead array was 10.9 KB (73%) — resent to every
   hero ten times a second though it changes only on a deed. Now it rides
   on change (plus a slow refresh). Bandwidth per hero halved at stage 50.
2. **AOI spatial bucketing (fix #2)** — measured **neutral** and kept
   (harmless, and it caps the per-viewer scan as the world grows).
3. **The forage scans (fix #3, from a CPU profile at 300 heroes).** The
   profiler's verdict: forageReadyFor 14.9% + forageNodeNear 6.6% + the
   state builder's forage rebuild 17.6% — every tick rebuilt the whole
   world's forage rows from scratch, and every hero's prompt scanned every
   forage node in the world. Forage nodes are static between world
   rebuilds, so their feed rows and spatial cells are now built once per
   rebuild, and the nearest-node lookup reads only the hero's own cell and
   its neighbours. Town-ground lookups also moved from "x,y" string keys to
   integer keys (isTownGround was 11.7% of all CPU on string hashing).

## What remains (the honest ceiling)

- **The wall now is the simulation itself** — monster ticks (~4,600 bodies),
  the darkness light windows, and per-viewer message building, all on one
  core. Past ~300 heroes the feed slows gracefully (2.8/s at 500) rather
  than failing. Carrying 500 at full 10 Hz would need the tick split
  across processes or a coarser far-field tick — an architectural change,
  not a bottleneck fix, and it is Daniel's call, not the loop's.
- **Founding a town costs a ~0.4 s event-loop pause** (towns 22–24 founded
  in 407/483/338 ms during seeding): founding copies the world grid. Rare
  and brief, but every connected player would feel the hitch. Fixing it
  means restructuring world storage — also architectural, also unfixed.
- Presence pulses at scale are fine: 1,742 answered in the final run's
  stages, none missed, none fatal.

**Bottom line for Daniel:** the Vale as built carries ~150 heroes at full
speed and 500 heroes slowed but alive, on one core and ~300 MB. The first
real ceiling is architectural (single-process tick), somewhere beyond 500.

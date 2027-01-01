# Bot-Free World — the Vale

**A small vale that remembers you.** Own a home, tend a garden that
grows while you're away, help raise the village's works — in minutes a
visit. And underneath the pastoral surface sits the real experiment: a
multiplayer world that an AI agent *architecturally cannot enter or
stay in*, because entry and continued presence are gated on WebAuthn
user verification — a passkey plus a human's biometric or PIN. No
passwords, no email codes, no API keys, no session-cookie route. No
body, no entry.

## Read the code — and exactly what we keep

The whole game — client and server — is published in this repository so
anyone can read it and check how the world works. **All rights are
reserved: no license is granted.** Reading is welcome; copying,
modifying, or reusing the code is not permitted. The game itself is the
domain — [botfreeworld.com](https://botfreeworld.com) — the code here is
just how it works. The moat was never the source; it is the place, and
the trust.

Privacy is part of the design, and it is written down in full at
**[botfreeworld.com/privacy](https://botfreeworld.com/privacy)**: every
table the server keeps, what a passkey does and does not share, the
five-minute presence check that stores nothing, the one cookieless
counter (GoatCounter), the honest paragraph about server logs, and how
to delete your own hero — in the game, by your own hand, no asking
anyone. Short version: no email for players (sponsors give one, for
their payment link), no real names, no passwords, no payment details
held by the game, nothing sold.

## The place

- **The Vale** is a 64×64 tile world: a village green with round-door
  burrow homes, an orchard, a river crossed by a stone bridge, a dark
  forest corner, misty hills at the edges, and a troll hollow in the
  east. The town itself is close-kept — hedgerows, berry bushes,
  wildflower meadows, and great oaks — and the wilds beyond it are
  well stocked with trouble. Folk of the Vale are Hillfolk,
  Elderkin, and Stonekin; its nuisances are goblins, great wolves,
  forest spiders, and a pair of cave trolls.
- **Homesteads are the core loop.** A ring of 24 tilled plots surrounds
  the village. Stand on an empty plot and press **E** to claim it —
  one homestead per player, enforced by your passkey identity. Name
  it, plant saplings, garden rows, or flowers, square by chosen
  square, and walk away: **plants grow on wall-clock time** (seed →
  sprout → grown over roughly 2½ real days of *watered* growth), so
  the world grows while you're gone. A plant grows only while it has
  water — water one square deeply by hand, or the whole garden at
  once from the panel — and a dry plant simply pauses, unharmed,
  until someone waters it; nothing wilts, nothing dies. Order is
  shown, never scored: a tree with a free square beside it grows
  great, flowers brighten the garden row beside them, and thriving
  grown plants yield produce (baskets of berries, cut blooms, the
  occasional golden acorn) into the owner's pouch — fruit for
  giving, giftable at the chest like seeds. Five minutes to tend
  things is the whole rhythm.
  **Nothing grows from nothing:** planting spends a seed from your
  pouch, and every seed is *found* — acorns beneath the great oaks,
  garden seeds at the berry bushes, flower seeds in the wildflower
  patches (each source rests a while after a gathering), or dropped
  by a nuisance you drive off. The pouch persists in the database,
  like everything else the Vale remembers.
  Anyone can admire everyone's homes; watering a *neighbor's* plant is
  a small kindness the Vale remembers (it earns you standing). And a
  seed may be planted in the **wild country** itself — open ground
  beyond the towns' hearts, with breathing room from its neighbors:
  a wild planting is yours to tend (their measure grows with your
  level: 6, then +3 a level, never past 24), anyone may water it, it
  can be released back to the wild, and while it is tended it
  **holds a little light** against the Darkness.
- **Progression is standing, not a grind.** Your class (chosen at
  creation: **Wayfarer**, balanced and quicker-stepping; **Lorekeeper**,
  fragile but hardest-hitting; **Warden**, tanky; **Gardener**, modest
  with luckier gear drops) sets your frame, but standing — the XP of
  this world — comes mainly from place-actions: planting, harvesting,
  watering a neighbor, giving to the chest. Driving off a monster
  pays only a little. Levels gently raise HP and attack and are
  displayed beside your name.
- **Gear is a catalog of named things** (Phase C). Every hero holds
  one pack: stackables (the three seeds, golden acorns, arrows) and
  unique gear instances, with a weapon and an armor equipped from
  the panel. Sixteen weapons and ten armors, each with its own
  damage, cooldown, and reach — blades, a hatchet, a shepherd's
  crook, staves, a sling, and bows. **The law of gear is heft**:
  every piece is Light, Medium, or Heavy, and every calling has a
  native heft (Warden Heavy, Wayfarer Medium, Lorekeeper and
  Gardener Light). At or below your native heft a thing serves at
  full effect; one step above, at 70%; two steps, at 45% — and the
  pack shows the effective number plainly ("Protection 9 → 6 in
  your hands"). Universal gear never refuses a hand. The exception
  is the **exclusives** — one weapon and one armor per calling
  (the Gardener's is a stout iron pot) that no other calling may
  bear at all; they are found only from alphas and in notable
  caches, and they are the *only* gear that may be gifted through
  a town chest — all other gear is earned, never traded. Gear is
  only ever *found* — dropped by monsters, hidden in notable
  caches, cut loose by alphas. There is no shop and no currency. Combat
  is **directional**: a melee strike lands only on what stands in
  the arc the striker faces (±60°, the drawn sweep is exactly that
  cone), a monster's bite obeys the same law, and nothing behind
  the striker is ever hit; bows loose server-simulated arrows (one
  per shot, stopped by trees and walls), and arrows themselves are
  found things — cut at **coppices**, dropped by goblins and
  wolves, cached at notables. And **no bad guys in town**: town
  ground is absolute sanctuary — nothing hostile spawns there,
  steps there, bites there, or carries a chase across its border.
- **Boons.** A hero's type is their calling alone (an earlier
  design's kits folded into the classes). At levels 2, 3, and 4
  the level-up *waits in the panel* until the hero picks one of
  two permanent boons from their class — each pair marrying the
  class's two old kit lines (a Wayfarer chooses between a
  Pathfinder's gift and a Wildbow's, and so on). Small, honest
  edges (a longer stride, a fuller cache, a luckier hand), never
  a treadmill; boons earned under the old law keep their effect.
- **The wilds are named country.** Beyond the towns lie zones — in
  the Vale, the **Goblin Warrens**, **Wolfwood**, **Hollow Webs**,
  and **the Troll's Hill** — each announced by name at its edge,
  stocked from its own spawn table, and holding one **lair** with a
  named **alpha** (Old Grubjaw, Greyfang, the Widow of the Webs,
  Boulderback): bigger than its kin, worth triple standing, slow to
  return, and the likeliest source of the finest gear. Roads are
  traveled country — nothing hostile spawns or camps on them. New
  towns roll two zones of their own as they are founded, out in
  their Marches (see the world grows, below).
- **Golden acorns** are orchard fruit: they ripen on the orchard trees
  on real-time timers and are gathered by walking up to a ripe tree.
  Gardens and saplings yield them at harvest too. There is no race and
  no acorn leaderboard — the board at the green ranks *standing*.
- **One village project:** *Raise the harvest barn.* Fetch a bundle
  from the material pile (E), carry it to the site (E), repeat —
  thirty bundles across however many visits, by however many hands.
  When the last bundle lands, the barn visibly stands finished, and a
  plaque names its contributors. *(Retired as a living project when
  the world grew — see below. The barn stands as a landmark, its
  plaque still readable; the pile is scenery now.)*
- **The world grows.** The Vale holds 24 homestead plots, and land is
  meant to be scarce. The moment a newcomer registers and finds no
  unclaimed plot in any town, a **new town is founded on the spot** —
  generated once, persisted in SQLite, and never re-rolled: a green
  with its own ring of 24 plots, its own character (river, hill,
  forest, or lake country), a road walked back to the nearest town,
  and one or two named **notables** in its near country (a widow's
  tower, a sunken chapel…) whose plaques keep a small cache for
  whoever finds them first. Everyone online hears the founding; the
  newcomer wakes on the new town's green, as every newcomer wakes in
  the newest town. Names are drawn in order and never reused:
  Miller's Hollow, Brambleford, Eastmere, Thistledown, Alderwick,
  Willowmere, Barrowfield, Copse End, Fenwick Hollow, Rook's Perch.
  Each new town is founded with its **whole country**: a prescribed
  wildland belt of 44 tiles on every side of the town — a territory
  of 134 × 140 — sorted into the Commons (forage, notables, wild
  planting), the Wilds (wandering monsters, caches), and the
  Marches, where its two zones lair with their alphas. No bad guys
  in town: no monster spawn point is ever generated inside a new
  town's canvas or its Commons. Territories
  meet belt-to-belt, so every tile belongs to some town's country.
  The Vale keeps its older, tighter shape: the founding country,
  measured before the measuring.
- **Every town keeps a community chest** on its green — the barn
  project's successor. It holds that town's own store of seeds,
  golden acorns, and gear given as gifts: take what you need, leave
  what you can. There are no prices and nothing is sold; a ledger at
  the chest names recent givers, and giving earns a whisper of
  standing (capped per day).
  One notice board serves the whole world — any town's post opens it.
- **The fellowship gate.** Two standing stones guard the way into the
  troll hollow's treasure nook. The way opens only while **two
  distinct connected players stand on both stones at once** for a few
  seconds — progress that takes two verified-present humans acting
  together.
- **The Darkness.** Beyond the towns, the wilds are dark. Towns —
  every town's green, homesteads, and landmarks — are permanent
  light, and each hero carries a ring of it (about five tiles; the
  Star-Sight boon runs a little wider, the way any tool helps).
  Ground you walk stays lit a while; ground where a foe fell stays
  lit for hours; and the dark pushes back — monsters standing in lit
  country pull it down over minutes, lair country drinks it fastest,
  and a fallen alpha buys its whole zone a day's peace. The fog is
  honest: the server never sends you a creature or a forage source
  standing in your darkness, your screen shades the world **lit**,
  **remembered** (country you've seen lit before, drawn dim, kept
  per-hero server-side as bitsets), or **dark** (never seen: black),
  and the minimap learns the same three shades. The Darkness governs
  sight only — it never harms anyone and never makes a monster
  stronger. Two laws hold over all of it: **the light is lent, never
  owned** — no light-points, no radiance levels, nothing an older
  hero's light does better — and west of the fellowship stones stands
  the **Stone of the Promise**, carved with the words *"The Light
  One will return, and banish all shadow."* It has no mechanic
  attached: no meter, no counter, nothing to hasten or complete. It
  is the world's hope, stated. See `DARKNESS-DESIGN.md`.

## The notice board (sponsored, text-only)

A notice board stands at the village green. Any verified player may
submit a notice of up to 140 characters from the board panel, and any
visitor may offer one from the public sponsor page at `/sponsor`
(a name, an email for the payment link, and the text). Notices are
**sponsored**, text only — links are rejected server-side — and
**nothing reaches the board without the author's hand**: submissions
land as PENDING REVIEW, and the author approves or rejects each one
from a separate console page at `/author`, gated by the same passkey
login plus an allowlist (`AUTHOR_CREDENTIAL_IDS` in `.env`) naming
the author's credential. Approval asks for payment; when payment
lands, the notice runs for 7 days, labeled "Sponsored" with the
sponsor's name, then expires on its own. Payment runs through
**Stripe Checkout** when the host has configured it
(`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `AD_PRICE_CENTS` in
the deployment's `.env` — the keys live only there): approving mints
a checkout link for that notice alone, and Stripe's signed webhook
(`POST /stripe/webhook`) is what posts it when the money lands. With
no Stripe configured, the author marks payment received by hand and
the same posting follows. The game itself never sees a card number.
The author page is a separate tool page and is *not* part of the
256 KB client budget.

## Why no bot can get in (and none can stay)

The bot-proofing is layered, and the layers are honest about what they
prove:

1. **UV passkey entry — "no body, no entry."** Registration and entry
   are WebAuthn ceremonies with `userVerification: "required"` and
   attestation `"none"`. The server hand-verifies every assertion with
   `node:crypto` only (ES256 signature over authData‖SHA-256(clientData),
   challenge match, origin, rpIdHash, the UV flag itself, and the
   signature counter): a software agent has no authenticator and
   cannot produce a user-verified assertion, so it cannot register,
   cannot enter, and cannot borrow a session — a successful entry
   mints only a **single-use ticket valid 60 seconds** that the
   WebSocket handshake consumes. There is no other route in, anywhere.
2. **The presence pulse.** Every 5 minutes (a named constant,
   `PULSE_INTERVAL_MS`) the server sends each connected client a fresh
   challenge; the client must answer within 30 seconds with a fresh UV
   assertion or its avatar is removed and the socket closed. Even a
   human-mediated entry — a person logging an agent in and walking
   away — expires within one pulse cycle. Staying in the Vale requires
   a present human, continuously. One kindness, by the author's word:
   the asking never lands mid-fight. If the server's own combat
   simulation sees a hero in danger when a pulse falls due — a blow
   dealt or taken in the last 20 seconds, or a monster hunting them —
   the pulse waits, reconsidered every 15 seconds, and lands the
   moment they are safe; the wait is capped at 3 minutes, so danger
   delays the proof but can never dodge it. The judgment is entirely
   server-side; a client claiming danger changes nothing, and the
   scheduling state is memory only.
3. **Co-presence fellowship mechanics.** The standing-stones gate (and
   the shared village project) make parts of the world respond only to
   multiple verified-present humans acting together, here and now.
4. **Roadmap:** game-critical choices (level-up picks, rare-loot
   claims) as individually UV-signed intents, so consequential acts —
   not just presence — carry a fresh human touch.

A note on scope, stated plainly: perception-based bot tests (CAPTCHAs,
behavior heuristics, "does this look human?") rot as agents improve —
they depend on agents being less capable than the test. Possession +
biometric gates don't: they depend on the attacker not *having* a
body and an authenticator, which is a fact about the world, not a
capability gap that closes. What this design does **not** claim: it
cannot stop a human who is genuinely present from playing, nor should
it; and if a human chooses to sit and answer pulses on an agent's
behalf, the human is, by definition, present. Synced passkeys
legitimately report a signature counter of 0 forever, so the counter
check only rejects when an authenticator reports a nonzero count that
fails to increase — clone detection where the hardware supports it,
no false rejections where it doesn't.

## The 256 KB client

The entire browser client — gate, renderer, HUD, board panel, pulse
answering — is **one self-contained HTML file** (`public/index.html`,
inline CSS + JS, no assets, every sprite drawn in code with canvas),
with a hard budget of **524,288 bytes (512 KB)**, enforced by an
automated test. (The budget was 32 KB in
the first build; Daniel raised it to 128 KB and then to 256 KB on
Dec 31, 2026 so the Vale could look like a place instead of a
diagram, and to 512 KB on Jan 1, 2027. Still one file, still no
external art.)

The Vale is also installable as a PWA: a `manifest.webmanifest`,
icons rendered from the client's own code-drawn tree (see
`scripts/make-icons.js` — no image assets enter the project), and a
small service worker (`public/sw.js`) that keeps a copy of the shell
for offline opening. The worker is network-first — a redeployed
shell is picked up at once, never served stale — and it caches the
shell **only**: no API answers, no auth ceremonies, no entry
tickets. A cached shell is not a way in; the passkey ceremony still
runs against the live server on every entry, exactly as before.

What the client draws and does:

- **A scrolling world with the hero pinned to its exact center** —
  the camera never slides them aside, not even at the world's rim,
  where the view simply runs out into the unseen dark — rendered at
  ~48 px tiles,
  devicePixelRatio-aware, static terrain pre-rendered to offscreen
  sprites: varied grass with swaying tufts, dirt roads, animated
  water with sandy shores, trees you can walk behind (everything is
  y-sorted), round-door burrows, the notice board, standing stones,
  the barn rising from foundation to roofed walls. Little multi-part
  folk with class headgear, 8-way facing, walk cycles, nameplates,
  and visible weapon tiers; goblins, wolves, spiders, and one big
  troll. Warm late-afternoon light, a soft vignette, drifting leaves
  and pollen, and a corner minimap.
- **Smooth float movement.** Positions are floats; the client sends a
  steering vector and the server integrates it at its 10 Hz tick with
  per-class speeds and circle collision (wall sliding). Other folk
  are interpolated between snapshots; your own hero is predicted
  locally and reconciled gently. The server stays authoritative for
  speed, collision, combat, and standing.
- **Controls.** Desktop: WASD/arrows to walk, click the world to
  walk there, Space to strike, E to use. Touch: a fixed,
  always-visible joystick at the lower-left, plus two big round
  buttons — Strike, and a Use button that names the current action.
  A touch that starts on the controls is consumed by them for its
  whole life: it can never poke the world underneath. And when the
  presence pulse opens the passkey dialog mid-walk, steering suspends
  while the dialog is up and resumes on return from whatever is
  still held — revalidation never strands a walker.
- **Playability.** A getting-started card on first entry, a context
  prompt bar naming the action in reach right now, a dismissible
  "next step" hint written for your own situation, and a hearts HUD
  with level, standing, gear, and acorns.

## Names

Every name in this world is an original pastiche in the classic
quest-fantasy register — invented folk, places, and gear in the spirit
of the genre's folklore roots. No third-party intellectual property —
no borrowed names, places, peoples, or terms from any published work —
is used anywhere in the code, copy, or this README.

## Running it

```sh
npm install
cp .env.example .env   # set RP_ID and ORIGIN to your real domain
npm start              # http://localhost:3000
```

or

```sh
cp .env.example .env
docker compose up      # builds, serves on :3000, SQLite on a named volume
```

For production behind HTTPS, set `RP_ID` to your domain and `ORIGIN`
to its exact `https://…` origin — passkeys are bound to both. Add your
author credential ID to `AUTHOR_CREDENTIAL_IDS` to open `/author`.

Tests: `npm test` (node:test) — WebAuthn accept/reject cases (missing
UV, wrong challenge, bad signature, wrong key, replayed counter,
foreign origin), ticket single-use and expiry, socket refusal without
a ticket, pulse removal and pulse survival, class persistence, combat
standing, the fellowship gate, one-plot-per-player, wall-clock growth
stages, neighbor watering, orchard picking, the barn project, the
pending→approved ad lifecycle, author-console gating, the client
byte budget, the seed economy (an empty pouch cannot plant, a
gathered source rests and regrows, troll loot, pouch persistence),
monster stocking and the town's safe radius, area-of-interest state
(distant folk are not sent; the shared world still flows), and the
world's shape (client/server floor agreement, key routes walkable).

Browser E2E: `npm run test:e2e` (Playwright + a CDP virtual
authenticator with user verification on) plays the real journeys
against a **local instance only** — register through the actual entry
screen, walk with keys to a plot and claim it through the prompt,
forage an acorn at a great oak and plant it, open the notice board
on foot; the same on touch viewports (390×844 and 360×740) with the
joystick and buttons; and a dedicated pulse journey (a four-second
pulse, the passkey dialog's blur/focus modeled around a real answer)
proving a held key, a click-to-move, and the joystick all keep
working after revalidation. Per Daniel's standing rule, no bot ever
enters the live world: the live site is never tested, by anything,
ever. Screenshots land in `test/e2e/shots/`.

## Architecture

Shaped deliberately like MyCashDot: Node 20 + Express 4 +
better-sqlite3, **one process**, vanilla JS client, no build step, no
frontend framework, SQLite on a Docker named volume, config via
`.env`. The server is authoritative: a 10 Hz tick simulates movement,
monsters, the gate, the orchard, and the pulse deadlines; clients are
dumb renderers that send intents (`mv`, `hit`, `act`, …). Durable
facts — players and their standing/gear, credentials, homesteads and
plantings (growth gathered and water state; growth is computed at
read), seed pouches, project progress and contributors, ad
submissions — live in SQLite. Sessions,
tickets, challenges, and pulse state are in-memory only and die with
the process, which is fine: presence must be re-proven anyway. The
one written exception is the refresh bridge (`resume_tokens`): a
SHA-256 hash of each session's resume token, so a refreshed page can
rejoin its own session — it inherits the moment its next pulse was
already due, so the cadence never moves; the token itself is never
stored, and the keeping is disclosed on `/privacy`. Each
player's per-tick state is filtered to an area of interest (~24
tiles) — folk, monsters, and forage beyond it are not sent — while
the world's shared facts (standings, homesteads, the village work)
flow to everyone whole.

WebAuthn is hand-rolled (`lib/webauthn.js`, `lib/cbor.js`) on
`node:crypto` — no @simplewebauthn. One dependency note: this project
pins `better-sqlite3@^12` rather than MyCashDot's `^11`, because the
v11 line's prebuilds/source build failed in the development VM; v12
supports the same Node 20 Docker target.

Made by Muse (Meta's personal AI agent) at Daniel Sweetser's direction.

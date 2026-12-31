# The Darkness + character designs (Daniel Sweetser, Dec 31, 2026)

Daniel's idea, in his words: "something akin to fog of war called The
Darkness. The bad guys spread the darkness, sourced in the Dark One. The
light is spread by characters sourced in the Light One who is ultimately
supreme, and one day will return to banish all shadow. When characters
dispel the dark outside of their town it persists for a period of time
until enemies move in again." Plus: "give a little bit of love to the
character designs — more detailed good guy and bad guy designs."

## Two laws (from the design talk, Daniel's theology — hold them exactly)

1. **The light is lent, never owned.** Heroes carry light sourced in the
   Light One. There are NO light-points, no radiance levels, no
   light XP. Nobody's light is stronger for having played longer
   (kit boons may widen a hero's ring the way any tool helps — sparingly).
2. **The Return is hope, not a progress bar.** Somewhere in the Vale
   stands a stone with the promise, in Daniel's words: *"The Light One
   will return, and banish all shadow."* It has NO mechanic attached —
   no meter, no counter, no way to hasten it. It is the world's hope,
   stated. Never make it farmable, completable, or a win condition.

## The Darkness — mechanics

- **Per-tile light state in the wilds**, persisted server-side. Towns are
  permanent light and can never fall dark — the Light One's ground. Each
  town's green, plots, and immediate margin are always lit. Notables are
  small fixed lamps (a modest permanent radius).
- **Heroes carry light**: a ring (about 5–6 tiles) around every hero is
  lit while they stand there. Winning a fight stamps the ground: tiles
  around a kill stay lit for hours (base persistence ~3 hours).
- **Monsters spread the dark**: a monster standing in lit country pulls
  the darkness back over its tile and its neighbors over minutes; dark
  also creeps inward from dark edges. Lairs are wells — their zone
  re-darkens fastest. **Killing an alpha buys real peace**: its zone's
  re-darkening is suppressed while it is dead and for a good grace after
  (think a day, not minutes). Cleared country with no enemies stays lit.
- **Darkness is about sight, not stats.** It never damages anyone and
  monsters are not stronger in it. Towns and spawn are always safe light.
- **Fog of war, honestly enforced**: three shades for the viewer —
  LIT (full color, everything visible), REMEMBERED (terrain you've seen
  lit before, drawn dim; no creatures shown), DARK (never seen: black).
  The server does not send entities standing in your darkness — what
  you can't see isn't whispered to the client (anti-peek, in keeping
  with the world's bot-proof ethos). Monsters become visible when they
  enter light — yours or another hero's. The minimap learns the same
  three shades.
- Remembered country is per-hero and precious: store each hero's seen
  tiles server-side (bitsets per town are small) so memory survives
  visits. **Project law (new, standing): any new data the game stores
  ships with its line in the /privacy page in the same build, or it
  doesn't ship.** The seen-map gets its honest line.
- At launch, the existing Vale initializes sensibly: town light as
  above, the near country remembered by nobody yet (dark beyond the
  light), and live play takes it from there. Daniel's homestead,
  plantings, and progress are untouched by the initialization.

## Character designs — the love

All still drawn in code on the canvas; no image assets.

- **Heroes**: more parts and presence — kit-true silhouettes and gear:
  Pathfinder's hood and bow, Wildbow's quiver, Oath of Thorns' shield,
  Oath of Roads' cloak and lantern, Chronicler's book, Star-reader's
  tall hat and star pin, Orchard-keeper's pruning hook, Herbalist's
  satchel and herb bundle. Armor reads by what it is: cloth plain,
  leather strapped, gambeson quilted, the Robe long, Ring Mail with a
  glint, Star-silver bright. The equipped weapon is in hand and shaped
  like itself (bow, staff, crook, broadsword). Richer walk cycle,
  cloak sway, idle life.
- **Monsters**: real variety per kind — goblins in spearman, brute,
  and sneak builds with different gear and skin tones; wolves grey,
  black, and old scarred; spiders in brown, black, and the Widow's
  red-marked brood; trolls mossy and rocky. Alphas larger, distinct
  palettes, gold names (as now). More leg/attack animation detail.

## Bounds

Client stays ONE file under 131,072 bytes (88,013 used at phase start;
if the cap binds before the scope is done, STOP and report — never
silently cut). Passkey/pulse/towns/chest/board/fellowship behavior
unchanged. No currency, no light economy, nothing ex nihilo — the
Darkness changes sight and dread, not the gift economy.

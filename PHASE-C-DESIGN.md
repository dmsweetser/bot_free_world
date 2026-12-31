# Phase C — Breadth: items, arms, classes, wilderness (Daniel Sweetser, Dec 31, 2026)

Daniel's commission, in his words: "wild areas to explore and attack enemies
in; varieties of items; a proper inventory; a proper class tree and character
level up setup (proper Baldur's Gate 2 style); an actual swinging sword; the
option of ranged weapons; varieties of weapons and armor; class-restricted
stuff." Build order is his: (1) items + inventory, (2) swing + ranged,
(3) gear catalog + restrictions, (4) class trees + level-up choices,
(5) wilderness zones.

## The guardrail (Daniel's founding law, restated by him for this phase)

Progression is a byproduct of living in the world, never a treadmill. XP
flows from exploring, fighting what is in your way, planting, giving,
finding notables — never from a repeatable loop meant to be farmed. Gear is
found, foraged, dropped, or gifted — never bought (there is no currency).
Nothing comes ex nihilo: even arrows are found things.

## 1. Items and inventory

- One inventory system for everything a hero carries: **stackables** (the
  three seed types, golden acorns, arrows) and **gear instances** (weapons,
  armor — each a unique possessed thing with a definition).
- Equip slots: **weapon** (main hand) and **armor** (body) — what the world
  can see is what you wear/wield.
- Panel inventory: pack list with counts, equip/unequip by tap/click,
  item's law shown on it (stats + class mark). Seed pouch folds into this.
- Migration: existing `weapon_tier`/`armor_tier` convert to the equivalent
  named items, equipped; the Phase A pouch becomes stackables. New heroes
  start with Hedge Knife + Cloth Coat, as items.
- The community chest accepts gear too — a broadsword in the chest is a
  gift like any other; the ledger names it. Class law applies at equip,
  not at taking.

## 2. Combat: the swing and the bow

- **Melee:** strike plays a visible swing — an arc in the hero's facing,
  drawn with the equipped blade, ~150 ms, hit resolving at the arc.
  Weapons carry damage / cooldown / arc-reach. Facing-arc preference stays.
- **Ranged:** with a bow equipped, strike looses an arrow: a real
  projectile, server-simulated — it flies, tiles stop it, the first monster
  it meets takes it. Costs 1 arrow from the pack; empty pack → the prompt
  says where arrows come from (goblin drops, notable caches, coppice
  forage, the chest). Aiming is by facing (8-way) on keys and touch alike;
  the Strike button serves both ways of fighting.

## 3. The catalog (original names, the Vale's voice — builder may extend, not rename)

Weapons (damage/speed/reach tradeoffs; class marks are law):
- Hedge Knife — starter, all classes.
- Woodman's Hatchet — fast, light.
- Vale Longknife — balanced.
- Shepherd's Crook — Gardener/Lorekeeper; modest, long reach.
- Thornwood Staff — Lorekeeper; slow, heavy for its class.
- Warden's Broadsword — Warden only; heavy.
- Star-forged Blade — Warden/Wayfarer; the top steel (troll drops, rare).
- Short Bow — Wayfarer/Warden. Sling — all classes, stones are free where
  they lie (no ammo item; weak). Long Bow — Wayfarer only; long range, slow.
Armor (defense with a speed price on the heavy end):
- Cloth Coat — starter, all. Leather Jerkin. Padded Gambeson.
- Lorekeeper's Robe — Lorekeeper; light, a whisper of standing from lore.
- Ring Mail — Warden/Wayfarer. Star-silver Mail — Warden; the top armor.
Drops: goblins carry hatchets, longknives, arrows; spiders drop flower
seed and (rare) a staff; wolves drop arrows and garden seed; the troll
drops the finest things, rarely a named blade. Notable caches hold gear.

## 4. Classes, kits, and level-ups (Baldur's Gate 2 style)

- Classes keep their identity and gain **kits**: at creation a hero picks
  class AND kit (BG2-faithful). Existing heroes (Daniel) choose a kit at
  their next level-up — nobody is rebuilt under anyone.
  - Wayfarer: **Pathfinder** (roads, sight, speed) / **Wildbow** (the bow).
  - Warden: **Oath of Thorns** (hold ground, melee) / **Oath of Roads**
    (patrol, monster-bane).
  - Lorekeeper: **Chronicler** (lore, standing) / **Star-reader**
    (notables, caches, sight).
  - Gardener: **Orchard-keeper** (trees, acorns) / **Herbalist**
    (forage, seeds).
- **Level-ups are choices.** At levels 2, 3, and 4 a level-up waits in the
  panel until the hero picks **one of two boons** from their kit. Boons are
  permanent. Build them from a shared vocabulary of effects (speed on
  roads, forage yield, drop luck, watering strength, swing haste, bow
  reach, monster deterrence, XP from place-actions, chest-giving standing)
  with kit-flavored names — the law differs by class, the machinery is one.
- **Restrictions are law:** a class may not equip what its mark forbids;
  the refusal states the law ("A Gardener may not bear the Broadsword").

## 5. Wilderness zones

- The wilds become **named country**: zones with a name shown on entry
  ("— Wolfwood —"), their own spawn tables and densities, off the roads.
  In the Vale's country: the Goblin Warrens, Wolfwood, the Troll's Hill,
  the Hollow Webs (spiders). Generated towns roll their zones likewise.
- Each zone holds **one lair** — a den/ruin with a cache and an alpha
  (a bigger, named monster: more HP, better drops). Alphas respawn slowly.
- Roads stay passable country: zones press on them, never camp them.

## Non-negotiables carried from earlier phases

Passkey gate and presence pulse untouched in behavior; towns/chest/board/
fellowship systems keep working; no currency anywhere; all names original;
the client stays ONE file under 131,072 bytes — if the cap binds before
the scope is done, STOP and report rather than silently cutting scope.

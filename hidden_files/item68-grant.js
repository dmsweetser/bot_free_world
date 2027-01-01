// Item 68 (Daniel, Jan 1, 2027): grant a starter Short Bow to
// every existing hero who holds NO ranged weapon. Runs inside
// the app container against the live DB through the game's own
// Store, so the grant is the same row the game itself would
// make. Idempotent: a hero already holding any ranged def is
// skipped, so a re-run grants nothing twice.
const { Store } = require('/app/lib/store.js');
const RANGED = ['sling', 'short-bow', 'long-bow', 'farshot', 'herdsman-sling', 'fen-bow', 'hollow-greatbow'];
const store = new Store('/data/bot_free_world.db');
const heroes = store.db.prepare('SELECT id, name FROM players ORDER BY id').all();
console.log('heroes before:', heroes.length);
let granted = 0;
for (const h of heroes) {
  const gear = store.gearOf(h.id);
  const hasRanged = gear.some((g) => RANGED.includes(g.def));
  if (hasRanged) {
    console.log(`skip  ${h.name} (id ${h.id}) — already holds a ranged weapon: ${gear.filter((g) => RANGED.includes(g.def)).map((g) => g.def).join(', ')}`);
    continue;
  }
  const row = store.addGear('short-bow', { ownerId: h.id });
  granted++;
  console.log(`GRANT ${h.name} (id ${h.id}) — Short Bow, gear row ${row.id}`);
}
const after = store.db.prepare('SELECT id, name FROM players ORDER BY id').all();
console.log('heroes after:', after.length);
console.log('granted:', granted);
for (const h of after) {
  const gear = store.gearOf(h.id);
  console.log(`verify ${h.name}: ${gear.length} gear rows; ranged: ${gear.filter((g) => RANGED.includes(g.def)).map((g) => g.def).join(', ') || 'NONE'}`);
}
store.db.close();

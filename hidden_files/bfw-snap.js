// Read-only production snapshot: everything of Daniel's the deploy
// must preserve — hero, homestead, plantings, gear, inventory,
// towns, and the world's shape. Prints one labeled JSON line each.
const Database = require('better-sqlite3');
const db = new Database('/data/bot_free_world.db', { readonly: true });
const q = (sql) => db.prepare(sql).all();
console.log('PLAYERS', JSON.stringify(q('SELECT * FROM players ORDER BY id')));
console.log('CREDENTIALS', JSON.stringify(q('SELECT id, player_id FROM credentials ORDER BY id')));
console.log('HOMESTEADS', JSON.stringify(q('SELECT * FROM homesteads ORDER BY plot_id')));
console.log('PLANTINGS', JSON.stringify(q('SELECT * FROM plantings ORDER BY id')));
console.log('GEAR', JSON.stringify(q('SELECT * FROM gear_items ORDER BY id')));
console.log('INVENTORY', JSON.stringify(q('SELECT * FROM inventory ORDER BY player_id, item')));
console.log('TOWNS', JSON.stringify(q('SELECT * FROM towns ORDER BY id')));
console.log('WORLD', JSON.stringify(q("SELECT key, value FROM world_meta WHERE key IN ('w','h','garden_v2') ORDER BY key")));
db.close();

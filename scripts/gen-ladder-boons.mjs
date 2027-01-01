// Item 61 generator (run once, output reviewed and committed
// as plain data in server.js): the forty pairs per class for
// levels 11–50. Only the nine WIRED fx keys are used (item 60's
// law: new boons are born honest). World-life keys lead; combat
// keys stay modest; ring appears exactly twice per class.
// Names are opener × noun combinations per class bank; ids are
// slugs, checked unique against the existing book.
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const used = new Set([...src.matchAll(/B\('([a-z0-9-]+)'/g)].map((m) => m[1]));

const BANKS = {
  gardener: {
    openA: ['Patient', 'Quiet', 'Deep', 'Generous', 'Steady', 'Long', 'Kind', 'Faithful'],
    nounA: ['Rows', 'Beds', 'Orchards', 'Gardens', 'Furrows', 'Seeds', 'Branches', 'Waters', 'Borders', 'Seasons'],
    openB: ['Strong', 'Sure', 'Calm', 'Bright', 'Warm', 'True', 'Stout', 'Gentle'],
    nounB: ['Paths', 'Lanes', 'Steps', 'Hands', 'Shoulders', 'Eyes', 'Lanterns', 'Gates', 'Hedges', 'Roads'],
    aKeys: [['water', 0.5], ['cache', 0.5], ['luck', 0.3], ['water', 0.75], ['cache', 0.75], ['luck', 0.35], ['water', 1], ['cache', 1]],
    bKeys: [['speed', 0.2], ['road', 0.3], ['ward', 1], ['haste', 0.1], ['speed', 0.25], ['road', 0.4], ['ward', 2], ['haste', 0.15]],
    teach: 'So the garden teaches.',
  },
  wayfarer: {
    openA: ['Patient', 'Quiet', 'Far', 'Generous', 'Steady', 'Long', 'Kind', 'Faithful'],
    nounA: ['Roads', 'Paths', 'Lanes', 'Crossings', 'Bridges', 'Milestones', 'Borders', 'Horizons', 'Fordings', 'Highways'],
    openB: ['Strong', 'Sure', 'Calm', 'Bright', 'Warm', 'True', 'Stout', 'Gentle'],
    nounB: ['Shots', 'Strides', 'Steps', 'Hands', 'Shoulders', 'Eyes', 'Lanterns', 'Marks', 'Hedges', 'Trails'],
    aKeys: [['road', 0.3], ['cache', 0.5], ['speed', 0.2], ['road', 0.4], ['cache', 0.75], ['speed', 0.25], ['road', 0.5], ['cache', 1]],
    bKeys: [['bow', 1], ['haste', 0.1], ['luck', 0.3], ['bow', 2], ['haste', 0.15], ['luck', 0.35], ['bow', 2], ['haste', 0.2]],
    teach: 'So the road teaches.',
  },
  warden: {
    openA: ['Patient', 'Quiet', 'Deep', 'Generous', 'Steady', 'Long', 'Kind', 'Faithful'],
    nounA: ['Hedges', 'Watches', 'Walls', 'Gates', 'Borders', 'Stands', 'Guards', 'Posts', 'Lines', 'Towers'],
    openB: ['Strong', 'Sure', 'Calm', 'Bright', 'Warm', 'True', 'Stout', 'Gentle'],
    nounB: ['Paths', 'Lanes', 'Steps', 'Hands', 'Shoulders', 'Eyes', 'Lanterns', 'Blows', 'Shields', 'Roads'],
    aKeys: [['ward', 2], ['cache', 0.5], ['water', 0.5], ['ward', 2], ['cache', 0.75], ['water', 0.75], ['ward', 3], ['cache', 1]],
    bKeys: [['haste', 0.1], ['road', 0.3], ['speed', 0.2], ['haste', 0.15], ['road', 0.4], ['speed', 0.25], ['haste', 0.2], ['ward', 2]],
    teach: 'So the watch teaches.',
  },
  lorekeeper: {
    openA: ['Patient', 'Quiet', 'Deep', 'Generous', 'Steady', 'Long', 'Kind', 'Faithful'],
    nounA: ['Records', 'Pages', 'Names', 'Stories', 'Verses', 'Letters', 'Accounts', 'Memories', 'Witnesses', 'Chronicles'],
    openB: ['Strong', 'Sure', 'Calm', 'Bright', 'Warm', 'True', 'Stout', 'Gentle'],
    nounB: ['Paths', 'Readings', 'Steps', 'Hands', 'Marks', 'Eyes', 'Lanterns', 'Gates', 'Signs', 'Roads'],
    aKeys: [['cache', 0.5], ['luck', 0.3], ['water', 0.5], ['cache', 0.75], ['luck', 0.35], ['water', 0.75], ['cache', 1], ['luck', 0.4]],
    bKeys: [['bow', 1], ['haste', 0.1], ['speed', 0.2], ['bow', 2], ['haste', 0.15], ['speed', 0.25], ['bow', 2], ['road', 0.3]],
    teach: 'So the record teaches.',
  },
};
const DESC = {
  water: 'Your watering runs deep and lasts.',
  cache: 'Hidden things open fuller to you.',
  luck: "The Vale’s small chances lean your way.",
  road: 'The old paths carry you kindly.',
  speed: 'Your stride settles in, long and easy.',
  haste: 'Your hands are quicker at their work.',
  bow: 'Your shot reaches the far mark.',
  ward: 'You stand like a hedge in weather.',
  ring: 'Your light reaches the far edge of the path.',
};
const slug = (name) => name.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const combos = (opens, nouns) => {
  const out = [];
  for (let i = 0; i < opens.length; i++) for (let j = 0; j < nouns.length; j++) out.push(`${opens[(i + j) % opens.length]} ${nouns[j]}`);
  return [...new Set(out)];
};

const boonLines = [];
const pairLines = { gardener: [], wayfarer: [], warden: [], lorekeeper: [] };
for (const [cls, bank] of Object.entries(BANKS)) {
  const aNames = combos(bank.openA, bank.nounA).slice(0, 40);
  const bNames = combos(bank.openB, bank.nounB).slice(0, 40);
  for (let lvl = 11; lvl <= 50; lvl++) {
    const i = lvl - 11;
    let [ak, av] = bank.aKeys[i % bank.aKeys.length];
    let [bk, bv] = bank.bKeys[i % bank.bKeys.length];
    // Ring exactly twice per class in the long ladder: the A
    // boon at levels 24 and 44 carries light + a cache blessing.
    let aFx, aKey = ak;
    if (lvl === 24 || lvl === 44) { aFx = { ring: 1, cache: 0.5 }; aKey = 'ring'; }
    else aFx = { [ak]: av };
    const aName = aNames[i], bName = bNames[i];
    // Ids carry the class prefix: the name banks overlap across
    // classes, and an id must never collide in the one book.
    const aId = `${cls}-${slug(aName)}`, bId = `${cls}-${slug(bName)}`;
    for (const id of [aId, bId]) { if (used.has(id)) throw new Error('id collision: ' + id); used.add(id); }
    const fxStr = (fx) => '{ ' + Object.entries(fx).map(([k, v]) => `${k}: ${v}`).join(', ') + ' }';
    boonLines.push(`  B('${aId}', '${aName}', '${DESC[aKey]} ${bank.teach}', ${fxStr(aFx)}),`);
    boonLines.push(`  B('${bId}', '${bName}', '${DESC[bk]} ${bank.teach}', ${fxStr({ [bk]: bv })}),`);
    pairLines[cls].push(`    boonPair('${aId}', '${bId}'),`);
  }
}
fs.writeFileSync('/tmp/ladder-boons.txt', boonLines.join('\n'));
fs.writeFileSync('/tmp/ladder-pairs.json', JSON.stringify(pairLines, null, 1));
console.log('boons:', boonLines.length, 'pairs per class:', Object.values(pairLines).map((p) => p.length).join(','));
console.log(boonLines.slice(0, 4).join('\n'));

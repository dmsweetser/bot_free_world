'use strict';
// SQLite persistence (better-sqlite3), mirroring MyCashDot's shape:
// one database file, players keyed by their WebAuthn credential.
// Long-lived facts live here: players and their standing/gear, who owns
// which homestead and what is planted in it (growth is computed from
// stored timestamps — the Vale grows while you are away), the village
// project's progress and contributors, and notice-board submissions.
// Sessions, tickets and challenges are deliberately in-memory only.
// The one written exception is the refresh bridge (resume_tokens):
// a SHA-256 hash — never the token itself — that lets a refreshed
// page rejoin its own live session. It is disclosed on /privacy.

const Database = require('better-sqlite3');

class Store {
  constructor(dbPath) {
    this.db = new Database(dbPath);
    if (dbPath !== ':memory:') this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL,
        color       INTEGER NOT NULL,              -- hue 0..359
        class       TEXT NOT NULL DEFAULT 'wayfarer',
        level       INTEGER NOT NULL DEFAULT 1,
        xp          INTEGER NOT NULL DEFAULT 0,    -- standing toward next level
        renown      INTEGER NOT NULL DEFAULT 0,    -- lifetime standing earned
        weapon_tier INTEGER NOT NULL DEFAULT 0,
        armor_tier  INTEGER NOT NULL DEFAULT 0,
        acorns      INTEGER NOT NULL DEFAULT 0,    -- lifetime golden acorns
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS credentials (
        id         TEXT PRIMARY KEY,               -- credential ID, base64url
        player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        jwk        TEXT NOT NULL,                  -- COSE key converted to JWK (JSON)
        sign_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS resume_tokens (
        player_id     INTEGER PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
        cred_id       TEXT NOT NULL,               -- the passkey this bridge belongs to
        token_hash    TEXT NOT NULL,               -- SHA-256 (hex) of the token; the token itself is never stored
        next_pulse_at INTEGER NOT NULL,            -- when the next presence proof falls due (the cadence anchor)
        expires_at    INTEGER NOT NULL             -- after this, the bridge is gone and the gate asks anew
      );
      CREATE TABLE IF NOT EXISTS homesteads (
        plot_id    INTEGER PRIMARY KEY,
        owner_id   INTEGER NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
        home_name  TEXT NOT NULL DEFAULT '',
        claimed_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS plantings (
        id             INTEGER PRIMARY KEY,
        plot_id        INTEGER NOT NULL,
        x              INTEGER NOT NULL,
        y              INTEGER NOT NULL,
        type           TEXT NOT NULL,              -- sapling | garden | flowers
        planted_at     INTEGER NOT NULL,           -- unix ms; growth is wall-clock
        water_bonus_ms INTEGER NOT NULL DEFAULT 0, -- growth gifted by watering
        last_watered_at INTEGER NOT NULL DEFAULT 0,
        UNIQUE (x, y)
      );
      CREATE TABLE IF NOT EXISTS projects (
        id       INTEGER PRIMARY KEY,
        key      TEXT NOT NULL UNIQUE,
        progress INTEGER NOT NULL DEFAULT 0,
        goal     INTEGER NOT NULL,
        done_at  INTEGER
      );
      CREATE TABLE IF NOT EXISTS project_contributors (
        project_id INTEGER NOT NULL,
        player_id  INTEGER NOT NULL,
        trips      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (project_id, player_id)
      );
      CREATE TABLE IF NOT EXISTS inventory (
        player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        item      TEXT NOT NULL,                   -- seed type: sapling | garden | flowers
        qty       INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (player_id, item)
      );
      CREATE TABLE IF NOT EXISTS ad_submissions (
        id           INTEGER PRIMARY KEY,
        player_id    INTEGER NOT NULL,             -- a hero's id; 0 = a visitor from the sponsor page
        player_name  TEXT NOT NULL,                -- snapshot at submission time
        contact      TEXT,                         -- where the payment link goes (sponsor page / console use)
        text         TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending_review',
        -- pending_review | payment_requested | live | rejected
        -- ('expired' is retired: a live notice runs for good now)
        submitted_at INTEGER NOT NULL,
        decided_at   INTEGER,
        paid_at      INTEGER,
        stripe_session TEXT,                       -- the Checkout session that pays for this notice
        stripe_url   TEXT,                         -- its payment link, for the author to send
        run_until    INTEGER                        -- live notices run until this ms epoch
      );
      -- The growing world (Phase B): the world itself is stored data.
      -- Sponsored-notice readership (Dec 31, 2026): ONLY the
      -- aggregate is ever kept — per notice, per day, how many
      -- distinct heroes were shown it. Who saw what is never
      -- written down anywhere; the day's dedupe marks live in the
      -- server's memory and are gone by tomorrow.
      CREATE TABLE IF NOT EXISTS ad_impressions (
        ad_id  INTEGER NOT NULL,
        day    TEXT NOT NULL,                    -- the server's calendar day, YYYY-MM-DD
        humans INTEGER NOT NULL DEFAULT 0,       -- distinct heroes shown the notice that day
        PRIMARY KEY (ad_id, day)
      );
      -- Towns, their terrain, roads, and notables are generated ONCE,
      -- persisted here, and never re-rolled. The composed world grid
      -- lives in world_meta as one string, next to its dimensions.
      CREATE TABLE IF NOT EXISTS world_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS towns (
        id         INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        cx         INTEGER NOT NULL,               -- green center (global tiles)
        cy         INTEGER NOT NULL,
        ox         INTEGER NOT NULL,               -- canvas origin in the world grid
        oy         INTEGER NOT NULL,
        w          INTEGER NOT NULL,               -- canvas size (the Vale: the whole 64×64)
        h          INTEGER NOT NULL,
        character  TEXT NOT NULL,                  -- vale | river | hill | forest | lake
        seed       INTEGER NOT NULL,
        chest_x    INTEGER NOT NULL,
        chest_y    INTEGER NOT NULL,
        board_x    INTEGER NOT NULL,
        board_y    INTEGER NOT NULL,
        road_x     INTEGER NOT NULL,               -- where roads leaving this town begin
        road_y     INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        created_for INTEGER                          -- the newcomer whose arrival founded it
      );
      CREATE TABLE IF NOT EXISTS plots (
        plot_id INTEGER PRIMARY KEY,               -- global; the Vale keeps 0..23
        town_id INTEGER NOT NULL REFERENCES towns(id),
        x       INTEGER NOT NULL,                  -- anchor (top-left tile), global
        y       INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notables (
        id      INTEGER PRIMARY KEY,
        town_id INTEGER NOT NULL,
        kind    TEXT NOT NULL,                     -- tower | ruin | chapel | quarry | watch
        name    TEXT NOT NULL,
        x       INTEGER NOT NULL,
        y       INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notable_claims (
        notable_id INTEGER NOT NULL,
        player_id  INTEGER NOT NULL,
        PRIMARY KEY (notable_id, player_id)        -- a notable's cache is found once per soul
      );
      CREATE TABLE IF NOT EXISTS chest_items (
        town_id INTEGER NOT NULL,
        item    TEXT NOT NULL,                     -- sapling | garden | flowers | acorn
        qty     INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (town_id, item)
      );
      CREATE TABLE IF NOT EXISTS chest_ledger (
        id          INTEGER PRIMARY KEY,
        town_id     INTEGER NOT NULL,
        player_id   INTEGER NOT NULL,
        player_name TEXT NOT NULL,
        item        TEXT NOT NULL,
        qty         INTEGER NOT NULL,
        kind        TEXT NOT NULL,                 -- gave | took
        at          INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chest_standing (
        player_id INTEGER NOT NULL,
        day       TEXT NOT NULL,                   -- UTC date; the daily cap on chest standing
        amount    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (player_id, day)
      );
      -- The Darkness: each hero's remembered country, one bitset per
      -- town region — the tiles that hero has seen in the light. It
      -- is how the world looks when they return to it: dim, not black.
      CREATE TABLE IF NOT EXISTS seen_tiles (
        player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        town_id   INTEGER NOT NULL,
        bits      BLOB NOT NULL,
        PRIMARY KEY (player_id, town_id)
      );
      -- Phase C: gear is a thing, not a number. Every weapon and piece
      -- of armor in the world is one row here — a unique possessed
      -- thing with a definition (its stats and law live in the server's
      -- catalog). Exactly one holder: a player (owner_id) or a town's
      -- community chest (town_id). Equipped pieces are named by the
      -- players.weapon_item / armor_item columns.
      -- The rebuild round (Dec 31, 2026): a fallen hero's pouch,
      -- spilled where they fell. One row per bundle: whose it was
      -- (id + the name as it read at the fall), where it lies, and
      -- what pouch goods wait inside it (seeds, produce, golden
      -- acorns — never gear, never arrows). It persists until any
      -- hero picks it up; delete/start-over sweeps it with its owner.
      CREATE TABLE IF NOT EXISTS bundles (
        id         INTEGER PRIMARY KEY,
        owner_id   INTEGER,
        owner_name TEXT NOT NULL,
        x          INTEGER NOT NULL,
        y          INTEGER NOT NULL,
        contents   TEXT NOT NULL,                  -- JSON {sapling,garden,flowers,berries,blooms,acorns}
        dropped_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gear_items (
        id       INTEGER PRIMARY KEY,
        def      TEXT NOT NULL,                    -- catalog id, e.g. 'vale-longknife'
        owner_id INTEGER REFERENCES players(id) ON DELETE CASCADE,
        town_id  INTEGER
      );
      -- Item 47 (Jan 1, 2027): name flags. A hero's name is the
      -- game's only free text; a player who finds one unfit for
      -- the Vale can flag it for the author, who alone can set a
      -- fitting name (there is no self-service rename). One open
      -- flag per flagger per hero; a rename resolves the flags.
      CREATE TABLE IF NOT EXISTS name_flags (
        id          INTEGER PRIMARY KEY,
        hero_id     INTEGER NOT NULL,
        flagger_id  INTEGER NOT NULL,
        created_at  INTEGER NOT NULL,
        resolved_at INTEGER,
        resolution  TEXT
      );
      -- Item 48, stage C (Jan 1, 2027): care traces. When a hero
      -- waters another hero's planting, the owner is told — who
      -- tended their garden while they were away. One unshown
      -- trace per (owner, planting); shown once, then kept only
      -- as history the author could audit.
      CREATE TABLE IF NOT EXISTS care_notes (
        id          INTEGER PRIMARY KEY,
        owner_id    INTEGER NOT NULL,
        planting_id INTEGER NOT NULL,
        tender_name TEXT NOT NULL,
        label       TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        shown_at    INTEGER
      );
    `);
    // The garden round (Dec 31, 2026): towns gain the bounds of
    // their whole country — the Levitical territory, canvas plus its
    // prescribed wildland belt — and plantings gain the keeping of
    // the new garden law: who planted them (a hero number; NULL once
    // released to the wild), their home town, and their water state
    // (growth gathered so far, the moment it was last settled, and
    // the moment their current drink runs out — a dry plant's growth
    // pauses; it never dies). Existing towns keep the country they
    // already are: their territory is their canvas, exactly.
    {
      const tcols = this.db.prepare('PRAGMA table_info(towns)').all().map((c) => c.name);
      if (!tcols.includes('tox')) {
        this.db.exec('ALTER TABLE towns ADD COLUMN tox INTEGER');
        this.db.exec('ALTER TABLE towns ADD COLUMN toy INTEGER');
        this.db.exec('ALTER TABLE towns ADD COLUMN tw INTEGER');
        this.db.exec('ALTER TABLE towns ADD COLUMN th INTEGER');
        this.db.exec('UPDATE towns SET tox = ox, toy = oy, tw = w, th = h WHERE tox IS NULL');
      }
      const pcols = this.db.prepare('PRAGMA table_info(plantings)').all().map((c) => c.name);
      if (!pcols.includes('planter_id')) this.db.exec('ALTER TABLE plantings ADD COLUMN planter_id INTEGER');
      if (!pcols.includes('home_town_id')) this.db.exec('ALTER TABLE plantings ADD COLUMN home_town_id INTEGER');
      if (!pcols.includes('growth_ms')) this.db.exec('ALTER TABLE plantings ADD COLUMN growth_ms INTEGER NOT NULL DEFAULT 0');
      if (!pcols.includes('anchor_at')) this.db.exec('ALTER TABLE plantings ADD COLUMN anchor_at INTEGER NOT NULL DEFAULT 0');
      if (!pcols.includes('water_until')) this.db.exec('ALTER TABLE plantings ADD COLUMN water_until INTEGER NOT NULL DEFAULT 0');
      if (!pcols.includes('last_yield_at')) this.db.exec('ALTER TABLE plantings ADD COLUMN last_yield_at INTEGER NOT NULL DEFAULT 0');
      // Item 48 (Jan 1, 2027): a planting keeps its variety (an
      // index into its kind's name × palette cross, dealt from
      // its ground's terroir at planting) and, when it grew from
      // a gifted seed or cutting, the giver's name — a garden is
      // a record of who has been generous to you.
    // Item 48, stage B: a stack remembers whose gift it last was
    // (a hero name, or NULL) — provenance for cuttings, kept with
    // the stack and passed to the planting grown from it.
    {
      const icols = this.db.prepare('PRAGMA table_info(inventory)').all().map((c) => c.name);
      if (!icols.includes('gift_from')) this.db.exec('ALTER TABLE inventory ADD COLUMN gift_from TEXT');
    }
      if (!pcols.includes('variety')) this.db.exec('ALTER TABLE plantings ADD COLUMN variety INTEGER');
      if (!pcols.includes('gift_from')) this.db.exec('ALTER TABLE plantings ADD COLUMN gift_from TEXT');
      // Item 57 (Jan 1, 2027): a planting may be a GOLDEN oak —
      // grown from a golden acorn, a permanent landmark. The flag
      // is the whole record; the law (never cleared, harvested,
      // or released) is enforced where those deeds live.
      if (!pcols.includes('golden')) this.db.exec('ALTER TABLE plantings ADD COLUMN golden INTEGER NOT NULL DEFAULT 0');
    }
    // Column migrations for databases written before the growing
    // world: acorn_pouch is the spendable acorn balance (players.acorns
    // stays the lifetime count); spawned marks a soul that has entered
    // at least once — pre-existing players have, so they default to 1,
    // while createPlayer writes 0 for the genuinely new.
    {
      const cols = this.db.prepare('PRAGMA table_info(players)').all().map((c) => c.name);
      if (!cols.includes('acorn_pouch')) {
        this.db.exec('ALTER TABLE players ADD COLUMN acorn_pouch INTEGER');
        this.db.exec('UPDATE players SET acorn_pouch = acorns WHERE acorn_pouch IS NULL');
      }
      if (!cols.includes('spawned')) {
        this.db.exec('ALTER TABLE players ADD COLUMN spawned INTEGER NOT NULL DEFAULT 1');
      }
      // The Tending (Dec 31, 2026): a hero's overflow — standing
      // earned past the ladder's top, kept to pour into a town —
      // and each town's Tending total, the poured sum it flourishes
      // by. Both start at nothing for every soul and town alike.
      if (!cols.includes('overflow')) {
        this.db.exec('ALTER TABLE players ADD COLUMN overflow INTEGER NOT NULL DEFAULT 0');
      }
      const tcols = this.db.prepare('PRAGMA table_info(towns)').all().map((c) => c.name);
      if (!tcols.includes('tending')) {
        this.db.exec('ALTER TABLE towns ADD COLUMN tending INTEGER NOT NULL DEFAULT 0');
      }
    }
    // Features-round columns: the last place a hero stood (so they
    // return to it), and the sponsored-notice pipeline's fields.
    // Statuses are renamed in the same pass: the old 'pending'
    // becomes 'pending_review' and 'approved' becomes 'live' (an
    // approved notice under the old rules was already running; its
    // run_until is untouched, so nothing on the board changes).
    {
      const cols = this.db.prepare('PRAGMA table_info(players)').all().map((c) => c.name);
      if (!cols.includes('last_x')) this.db.exec('ALTER TABLE players ADD COLUMN last_x REAL');
      if (!cols.includes('last_y')) this.db.exec('ALTER TABLE players ADD COLUMN last_y REAL');
      const acols = this.db.prepare('PRAGMA table_info(ad_submissions)').all().map((c) => c.name);
      // The author byline (Dec 31, 2026): a sponsored notice now
      // carries its author's name as its own kept fact, shown with
      // the notice and its date for as long as it runs — and a live
      // notice runs for good now, so the byline is backfilled from
      // the name every existing notice already carried.
      if (!acols.includes('author')) {
        this.db.exec('ALTER TABLE ad_submissions ADD COLUMN author TEXT');
        this.db.exec('UPDATE ad_submissions SET author = player_name WHERE author IS NULL');
      }
      // The private stats link's token (Dec 31, 2026): issued when
      // a notice goes live, unguessable, shown to the author to
      // relay to the sponsor. It opens only that notice's counts.
      if (!acols.includes('stats_token')) {
        this.db.exec('ALTER TABLE ad_submissions ADD COLUMN stats_token TEXT');
      }
      if (!acols.includes('contact')) this.db.exec('ALTER TABLE ad_submissions ADD COLUMN contact TEXT');
      if (!acols.includes('paid_at')) this.db.exec('ALTER TABLE ad_submissions ADD COLUMN paid_at INTEGER');
      if (!acols.includes('stripe_session')) this.db.exec('ALTER TABLE ad_submissions ADD COLUMN stripe_session TEXT');
      if (!acols.includes('stripe_url')) this.db.exec('ALTER TABLE ad_submissions ADD COLUMN stripe_url TEXT');
      this.db.exec("UPDATE ad_submissions SET status = 'pending_review' WHERE status = 'pending'");
      this.db.exec("UPDATE ad_submissions SET status = 'live' WHERE status = 'approved'");
    }
    // Phase C columns: a hero's kit, their chosen boons (JSON), the
    // level-ups waiting for a choice, and the gear instances they
    // have equipped. Then the one-time migration that turns the old
    // weapon_tier / armor_tier numbers into the equivalent NAMED
    // items, equipped — nobody loses the blade they already hold.
    // The class redesign (Dec 31, 2026) retired kits: the column
    // stays (history is history) but is nulled for every hero and
    // never written again — a hero's type is their class alone.
    {
      const cols = this.db.prepare('PRAGMA table_info(players)').all().map((c) => c.name);
      if (!cols.includes('kit')) this.db.exec('ALTER TABLE players ADD COLUMN kit TEXT');
      this.db.exec('UPDATE players SET kit = NULL WHERE kit IS NOT NULL');
      if (!cols.includes('boons')) this.db.exec("ALTER TABLE players ADD COLUMN boons TEXT NOT NULL DEFAULT '[]'");
      if (!cols.includes('pending_levels')) this.db.exec('ALTER TABLE players ADD COLUMN pending_levels INTEGER NOT NULL DEFAULT 0');
      if (!cols.includes('weapon_item')) this.db.exec('ALTER TABLE players ADD COLUMN weapon_item INTEGER');
      if (!cols.includes('armor_item')) this.db.exec('ALTER TABLE players ADD COLUMN armor_item INTEGER');
      if (!cols.includes('gear_v1')) {
        this.db.exec('ALTER TABLE players ADD COLUMN gear_v1 INTEGER NOT NULL DEFAULT 0');
        const TIER_W = ['hedge-knife', 'huntsmans-blade', 'bright-sword', 'star-forged-blade'];
        const TIER_A = ['cloth-coat', 'leather-jerkin', 'ring-mail', 'star-silver-mail'];
        const rows = this.db.prepare('SELECT id, weapon_tier, armor_tier FROM players').all();
        const ins = this.db.prepare('INSERT INTO gear_items (def, owner_id) VALUES (?, ?)');
        const setw = this.db.prepare('UPDATE players SET weapon_item = ? WHERE id = ?');
        const seta = this.db.prepare('UPDATE players SET armor_item = ? WHERE id = ?');
        const mark = this.db.prepare('UPDATE players SET gear_v1 = 1 WHERE id = ?');
        this.db.transaction(() => {
          for (const r of rows) {
            const w = ins.run(TIER_W[r.weapon_tier] ?? 'hedge-knife', r.id);
            setw.run(Number(w.lastInsertRowid), r.id);
            const a = ins.run(TIER_A[r.armor_tier] ?? 'cloth-coat', r.id);
            seta.run(Number(a.lastInsertRowid), r.id);
            mark.run(r.id);
          }
        })();
      }
    }
    const P = (sql) => this.db.prepare(sql);
    this.stmt = {
      createPlayer: P('INSERT INTO players (name, color, class, spawned) VALUES (?, ?, ?, 0)'),
      markSpawned: P('UPDATE players SET spawned = 1 WHERE id = ?'),
      gatherAcorn: P('UPDATE players SET acorns = acorns + 1, acorn_pouch = COALESCE(acorn_pouch, acorns) + 1 WHERE id = ?'),
      takePouchAcorn: P('UPDATE players SET acorn_pouch = acorn_pouch - 1 WHERE id = ? AND COALESCE(acorn_pouch, 0) > 0'),
      givePouchAcorn: P('UPDATE players SET acorn_pouch = COALESCE(acorn_pouch, acorns) + 1 WHERE id = ?'),
      addPouchAcorns: P('UPDATE players SET acorn_pouch = COALESCE(acorn_pouch, 0) + ? WHERE id = ?'),
      clearPouchAcorns: P('UPDATE players SET acorn_pouch = 0 WHERE id = ?'),
      addBundle: P('INSERT INTO bundles (owner_id, owner_name, x, y, contents, dropped_at) VALUES (?, ?, ?, ?, ?, ?)'),
      allBundles: P('SELECT * FROM bundles ORDER BY id'),
      bundleAt: P('SELECT * FROM bundles WHERE x = ? AND y = ? ORDER BY id LIMIT 1'),
      removeBundle: P('DELETE FROM bundles WHERE id = ?'),
      delBundlesOf: P('DELETE FROM bundles WHERE owner_id = ?'),
      worldMeta: P('SELECT value FROM world_meta WHERE key = ?'),
      setWorldMeta: P('INSERT INTO world_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
      addTown: P(`INSERT INTO towns (id, name, cx, cy, ox, oy, w, h, character, seed, chest_x, chest_y, board_x, board_y, road_x, road_y, created_at, created_for, tox, toy, tw, th)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      allTowns: P('SELECT * FROM towns ORDER BY id'),
      addPlot: P('INSERT INTO plots (plot_id, town_id, x, y) VALUES (?, ?, ?, ?)'),
      allPlots: P('SELECT * FROM plots ORDER BY plot_id'),
      addNotable: P('INSERT INTO notables (town_id, kind, name, x, y) VALUES (?, ?, ?, ?, ?)'),
      allNotables: P('SELECT * FROM notables ORDER BY id'),
      notableClaim: P('SELECT 1 AS x FROM notable_claims WHERE notable_id = ? AND player_id = ?'),
      addNotableClaim: P('INSERT OR IGNORE INTO notable_claims (notable_id, player_id) VALUES (?, ?)'),
      chestQty: P('SELECT qty FROM chest_items WHERE town_id = ? AND item = ?'),
      chestAdd: P(`INSERT INTO chest_items (town_id, item, qty) VALUES (?, ?, ?)
                   ON CONFLICT (town_id, item) DO UPDATE SET qty = qty + excluded.qty`),
      chestTake: P('UPDATE chest_items SET qty = qty - 1 WHERE town_id = ? AND item = ? AND qty > 0'),
      chestLedgerAdd: P('INSERT INTO chest_ledger (town_id, player_id, player_name, item, qty, kind, at) VALUES (?, ?, ?, ?, ?, ?, ?)'),
      chestLedger: P('SELECT * FROM chest_ledger WHERE town_id = ? ORDER BY id DESC LIMIT ?'),
      chestStandingDay: P('SELECT amount FROM chest_standing WHERE player_id = ? AND day = ?'),
      chestStandingAdd: P(`INSERT INTO chest_standing (player_id, day, amount) VALUES (?, ?, ?)
                           ON CONFLICT (player_id, day) DO UPDATE SET amount = amount + excluded.amount`),
      addCredential: P('INSERT INTO credentials (id, player_id, jwk, sign_count) VALUES (?, ?, ?, ?)'),
      getCredential: P('SELECT * FROM credentials WHERE id = ?'),
      setResume: P(`INSERT INTO resume_tokens (player_id, cred_id, token_hash, next_pulse_at, expires_at) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (player_id) DO UPDATE SET cred_id = excluded.cred_id, token_hash = excluded.token_hash, next_pulse_at = excluded.next_pulse_at, expires_at = excluded.expires_at`),
      getResumeByHash: P('SELECT * FROM resume_tokens WHERE token_hash = ?'),
      touchResume: P('UPDATE resume_tokens SET next_pulse_at = ?, expires_at = ? WHERE player_id = ?'),
      delResume: P('DELETE FROM resume_tokens WHERE player_id = ?'),
      credIdForPlayer: P('SELECT id FROM credentials WHERE player_id = ?'),
      getPlayer: P('SELECT * FROM players WHERE id = ?'),
      setSignCount: P('UPDATE credentials SET sign_count = ? WHERE id = ?'),
      addAcorn: P('UPDATE players SET acorns = acorns + 1 WHERE id = ?'),
      setProgress: P('UPDATE players SET level = ?, xp = ?, renown = ?, weapon_tier = ?, armor_tier = ? WHERE id = ?'),
      top: P('SELECT name, renown FROM players ORDER BY renown DESC, level DESC, id ASC LIMIT ?'),
      claimPlot: P('INSERT INTO homesteads (plot_id, owner_id) VALUES (?, ?)'),
      homesteadByOwner: P('SELECT * FROM homesteads WHERE owner_id = ?'),
      homesteadByPlot: P('SELECT * FROM homesteads WHERE plot_id = ?'),
      allHomesteads: P(
        `SELECT h.plot_id, h.owner_id, h.home_name, p.name AS owner_name
           FROM homesteads h JOIN players p ON p.id = h.owner_id ORDER BY h.plot_id`
      ),
      setHomeName: P('UPDATE homesteads SET home_name = ? WHERE plot_id = ?'),
      addPlanting: P('INSERT INTO plantings (plot_id, x, y, type, planted_at) VALUES (?, ?, ?, ?, ?)'),
      plantingAt: P('SELECT * FROM plantings WHERE x = ? AND y = ?'),
      plantingById: P('SELECT * FROM plantings WHERE id = ?'),
      plantingsByPlot: P('SELECT * FROM plantings WHERE plot_id = ? ORDER BY id'),
      allPlantings: P('SELECT * FROM plantings ORDER BY id'),
      countPlantings: P('SELECT COUNT(*) AS n FROM plantings WHERE plot_id = ?'),
      removePlanting: P('DELETE FROM plantings WHERE id = ?'),
      waterPlanting: P('UPDATE plantings SET water_bonus_ms = water_bonus_ms + ?, last_watered_at = ? WHERE id = ?'),
      // The garden law's keeping: attribution, home town, and the
      // water state, written by the server's settle-and-drink flow.
      setPlantingGarden: P('UPDATE plantings SET planter_id = ?, home_town_id = ?, growth_ms = ?, anchor_at = ?, water_until = ?, last_yield_at = ? WHERE id = ?'),
      settlePlanting: P('UPDATE plantings SET growth_ms = ?, anchor_at = ? WHERE id = ?'),
      drinkPlanting: P('UPDATE plantings SET growth_ms = ?, anchor_at = ?, water_until = ?, last_watered_at = ? WHERE id = ?'),
      yieldPlanting: P('UPDATE plantings SET last_yield_at = ? WHERE id = ?'),
      wildPlantingsOf: P('SELECT * FROM plantings WHERE plot_id = -1 AND planter_id = ? ORDER BY id'),
      releasePlanting: P('UPDATE plantings SET planter_id = NULL WHERE id = ?'),
      releasePlantingsOf: P('UPDATE plantings SET planter_id = NULL WHERE plot_id = -1 AND planter_id = ?'),
      ensureProject: P('INSERT OR IGNORE INTO projects (key, goal) VALUES (?, ?)'),
      getProject: P('SELECT * FROM projects WHERE key = ?'),
      bumpProject: P('UPDATE projects SET progress = progress + 1 WHERE id = ?'),
      completeProject: P('UPDATE projects SET done_at = ? WHERE id = ?'),
      bumpContributor: P(
        `INSERT INTO project_contributors (project_id, player_id, trips) VALUES (?, ?, 1)
         ON CONFLICT (project_id, player_id) DO UPDATE SET trips = trips + 1`
      ),
      contributors: P(
        `SELECT p.name AS name, c.trips AS trips FROM project_contributors c
           JOIN players p ON p.id = c.player_id WHERE c.project_id = ? ORDER BY c.trips DESC, p.name`
      ),
      seedQty: P('SELECT qty FROM inventory WHERE player_id = ? AND item = ?'),
      addSeed: P(
        `INSERT INTO inventory (player_id, item, qty) VALUES (?, ?, ?)
         ON CONFLICT (player_id, item) DO UPDATE SET qty = qty + excluded.qty`
      ),
      takeSeed: P('UPDATE inventory SET qty = qty - 1 WHERE player_id = ? AND item = ? AND qty > 0'),
      takeStack: P('UPDATE inventory SET qty = qty - ? WHERE player_id = ? AND item = ? AND qty >= ?'),
      dropStack: P('DELETE FROM inventory WHERE player_id = ? AND item = ?'),
      getSeen: P('SELECT town_id, bits FROM seen_tiles WHERE player_id = ?'),
      setSeen: P(`INSERT INTO seen_tiles (player_id, town_id, bits) VALUES (?, ?, ?)
                  ON CONFLICT (player_id, town_id) DO UPDATE SET bits = excluded.bits`),
      addGear: P('INSERT INTO gear_items (def, owner_id, town_id) VALUES (?, ?, ?)'),
      gearById: P('SELECT * FROM gear_items WHERE id = ?'),
      gearOfPlayer: P('SELECT * FROM gear_items WHERE owner_id = ? ORDER BY id'),
      gearOfTown: P('SELECT * FROM gear_items WHERE town_id = ? ORDER BY id'),
      moveGear: P('UPDATE gear_items SET owner_id = ?, town_id = ? WHERE id = ?'),
      delGearById: P('DELETE FROM gear_items WHERE id = ?'),
      setWeaponItem: P('UPDATE players SET weapon_item = ? WHERE id = ?'),
      setArmorItem: P('UPDATE players SET armor_item = ? WHERE id = ?'),
      setCharacter: P('UPDATE players SET level = ?, xp = ?, renown = ?, boons = ?, pending_levels = ?, overflow = ? WHERE id = ?'),
      addTending: P('UPDATE towns SET tending = tending + ? WHERE id = ?'),
      setTending: P('UPDATE towns SET tending = ? WHERE id = ?'),
      rebindCredential: P('UPDATE credentials SET player_id = ? WHERE id = ?'),
      setLastPos: P('UPDATE players SET last_x = ?, last_y = ? WHERE id = ?'),
      addAd: P('INSERT INTO ad_submissions (player_id, player_name, author, contact, text, submitted_at) VALUES (?, ?, ?, ?, ?, ?)'),
      pendingAdCount: P("SELECT COUNT(*) AS n FROM ad_submissions WHERE player_id = ? AND status = 'pending_review'"),
      pendingContactCount: P("SELECT COUNT(*) AS n FROM ad_submissions WHERE contact = ? AND status = 'pending_review'"),
      pendingReviewTotal: P("SELECT COUNT(*) AS n FROM ad_submissions WHERE status = 'pending_review'"),
      pendingAds: P("SELECT * FROM ad_submissions WHERE status = 'pending_review' ORDER BY id"),
      adsByStatus: P('SELECT * FROM ad_submissions WHERE status = ? ORDER BY id'),
      liveAds: P("SELECT * FROM ad_submissions WHERE status = 'live' ORDER BY paid_at DESC, id DESC"),
      recentAds: P('SELECT * FROM ad_submissions ORDER BY id DESC LIMIT 50'),
      getAd: P('SELECT * FROM ad_submissions WHERE id = ?'),
      adRequestPayment: P("UPDATE ad_submissions SET status = 'payment_requested', decided_at = ? WHERE id = ?"),
      adSetSession: P('UPDATE ad_submissions SET stripe_session = ?, stripe_url = ? WHERE id = ?'),
      adPaid: P("UPDATE ad_submissions SET status = 'live', paid_at = ?, run_until = NULL WHERE id = ?"),
      setStatsToken: P('UPDATE ad_submissions SET stats_token = ? WHERE id = ?'),
      adByToken: P('SELECT * FROM ad_submissions WHERE stats_token = ?'),
      bumpImpression: P(`INSERT INTO ad_impressions (ad_id, day, humans) VALUES (?, ?, 1)
                         ON CONFLICT (ad_id, day) DO UPDATE SET humans = humans + 1`),
      impressionsFor: P('SELECT day, humans FROM ad_impressions WHERE ad_id = ? ORDER BY day'),
      impressionsTotal: P('SELECT COALESCE(SUM(humans), 0) AS n FROM ad_impressions WHERE ad_id = ?'),
      adReject: P("UPDATE ad_submissions SET status = 'rejected', decided_at = ? WHERE id = ?"),
      decideAd: P('UPDATE ad_submissions SET status = ?, decided_at = ?, run_until = ? WHERE id = ?'),
      // Self-delete: every row keyed to one hero, swept in one pass.
      delCredentials: P('DELETE FROM credentials WHERE player_id = ?'),
      delResumeRow: P('DELETE FROM resume_tokens WHERE player_id = ?'),
      delHomestead: P('DELETE FROM homesteads WHERE owner_id = ?'),
      delPlantingsOfPlot: P('DELETE FROM plantings WHERE plot_id = ?'),
      delInventory: P('DELETE FROM inventory WHERE player_id = ?'),
      delGear: P('DELETE FROM gear_items WHERE owner_id = ?'),
      delChestLedger: P('DELETE FROM chest_ledger WHERE player_id = ?'),
      delChestStanding: P('DELETE FROM chest_standing WHERE player_id = ?'),
      delNotableClaims: P('DELETE FROM notable_claims WHERE player_id = ?'),
      // (No delAds: sponsored notices are never swept with a hero —
      // see the note in deletePlayer.)
      delSeen: P('DELETE FROM seen_tiles WHERE player_id = ?'),
      delContributors: P('DELETE FROM project_contributors WHERE player_id = ?'),
      nullTownFounder: P('UPDATE towns SET created_for = NULL WHERE created_for = ?'),
      delPlayer: P('DELETE FROM players WHERE id = ?'),
    };
  }

  createPlayer(name, color, cls) {
    const info = this.stmt.createPlayer.run(name, color, cls);
    return this.stmt.getPlayer.get(info.lastInsertRowid);
  }

  // Item 47: the name fence's store half — flags in, renames out.
  addNameFlag(heroId, flaggerId, now) {
    const open = this.db.prepare(
      'SELECT id FROM name_flags WHERE hero_id = ? AND flagger_id = ? AND resolved_at IS NULL'
    ).get(heroId, flaggerId);
    if (open) return false;
    this.db.prepare('INSERT INTO name_flags (hero_id, flagger_id, created_at) VALUES (?, ?, ?)')
      .run(heroId, flaggerId, now);
    return true;
  }

  openNameFlags() {
    return this.db.prepare(`
      SELECT f.hero_id AS heroId, p.name AS heroName, COUNT(*) AS flags,
             MIN(f.created_at) AS firstAt,
             GROUP_CONCAT(q.name, ', ') AS flaggers
      FROM name_flags f
      JOIN players p ON p.id = f.hero_id
      JOIN players q ON q.id = f.flagger_id
      WHERE f.resolved_at IS NULL
      GROUP BY f.hero_id ORDER BY firstAt ASC
    `).all();
  }

  renamePlayer(id, name) {
    this.db.prepare('UPDATE players SET name = ? WHERE id = ?').run(name, id);
  }

  // Item 48, stage C: care traces — a neighbor's watering,
  // remembered for the owner until they next hear it.
  addCareNote(ownerId, plantingId, tenderName, label, now) {
    const open = this.db.prepare(
      'SELECT id FROM care_notes WHERE owner_id = ? AND planting_id = ? AND shown_at IS NULL'
    ).get(ownerId, plantingId);
    if (open) return false;
    this.db.prepare('INSERT INTO care_notes (owner_id, planting_id, tender_name, label, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(ownerId, plantingId, tenderName, label, now);
    return true;
  }

  unshownCareNotes(ownerId) {
    return this.db.prepare(
      'SELECT id, tender_name AS tenderName, label, created_at AS createdAt FROM care_notes WHERE owner_id = ? AND shown_at IS NULL ORDER BY created_at ASC'
    ).all(ownerId);
  }

  markCareNotesShown(ids, now) {
    if (!ids.length) return;
    const q = this.db.prepare('UPDATE care_notes SET shown_at = ? WHERE id = ?');
    for (const id of ids) q.run(now, id);
  }

  // Item 48: a planting's variety and provenance, set once at
  // planting (or dealt to an older planting by the boot backfill).
  setPlantingVariety(id, variety, giftFrom = null) {
    this.db.prepare('UPDATE plantings SET variety = ?, gift_from = ? WHERE id = ?')
      .run(variety, giftFrom, id);
  }

  // Item 57: mark a planting as a golden oak (see the migration).
  setPlantingGolden(id) {
    this.db.prepare('UPDATE plantings SET golden = 1 WHERE id = ?').run(id);
  }

  resolveNameFlags(heroId, resolution, now) {
    this.db.prepare('UPDATE name_flags SET resolved_at = ?, resolution = ? WHERE hero_id = ? AND resolved_at IS NULL')
      .run(now, resolution, heroId);
  }

  addCredential({ id, playerId, jwk, signCount }) {
    this.stmt.addCredential.run(id, playerId, JSON.stringify(jwk), signCount);
    return this.getCredential(id);
  }

  getCredential(id) {
    const row = this.stmt.getCredential.get(id);
    if (!row) return null;
    return { ...row, jwk: JSON.parse(row.jwk) };
  }

  credIdForPlayer(playerId) {
    const row = this.stmt.credIdForPlayer.get(playerId);
    return row ? row.id : null;
  }

  getPlayer(id) {
    return this.stmt.getPlayer.get(id) || null;
  }

  setSignCount(credId, n) {
    this.stmt.setSignCount.run(n, credId);
  }

  addAcorn(playerId) {
    this.stmt.addAcorn.run(playerId);
    return this.stmt.getPlayer.get(playerId).acorns;
  }

  setProgress(playerId, { level, xp, renown, weaponTier, armorTier }) {
    this.stmt.setProgress.run(level, xp, renown, weaponTier, armorTier, playerId);
  }

  top(n) {
    return this.stmt.top.all(n);
  }

  // -- Homesteads & plantings -------------------------------------------
  claimPlot(plotId, ownerId) {
    this.stmt.claimPlot.run(plotId, ownerId);
    return this.stmt.homesteadByPlot.get(plotId);
  }
  homesteadByOwner(ownerId) { return this.stmt.homesteadByOwner.get(ownerId) || null; }
  homesteadByPlot(plotId) { return this.stmt.homesteadByPlot.get(plotId) || null; }
  allHomesteads() { return this.stmt.allHomesteads.all(); }
  setHomeName(plotId, name) { this.stmt.setHomeName.run(name, plotId); }

  addPlanting(plotId, x, y, type, plantedAt) {
    const info = this.stmt.addPlanting.run(plotId, x, y, type, plantedAt);
    return this.stmt.plantingAt.get(x, y) || { id: info.lastInsertRowid };
  }
  plantingAt(x, y) { return this.stmt.plantingAt.get(x, y) || null; }
  plantingById(id) { return this.stmt.plantingById.get(id) || null; }
  plantingsByPlot(plotId) { return this.stmt.plantingsByPlot.all(plotId); }
  allPlantings() { return this.stmt.allPlantings.all(); }
  countPlantings(plotId) { return this.stmt.countPlantings.get(plotId).n; }
  removePlanting(id) { this.stmt.removePlanting.run(id); }
  waterPlanting(id, bonusMs, now) { this.stmt.waterPlanting.run(bonusMs, now, id); }
  // The garden law: attribution and water state, kept with the row.
  setPlantingGarden(id, { planterId, homeTownId, growthMs, anchorAt, waterUntil, lastYieldAt }) {
    this.stmt.setPlantingGarden.run(planterId ?? null, homeTownId ?? null, growthMs || 0, anchorAt || 0, waterUntil || 0, lastYieldAt || 0, id);
    return this.db.prepare('SELECT * FROM plantings WHERE id = ?').get(id);
  }
  settlePlanting(id, growthMs, anchorAt) { this.stmt.settlePlanting.run(growthMs, anchorAt, id); }
  drinkPlanting(id, growthMs, anchorAt, waterUntil, now) { this.stmt.drinkPlanting.run(growthMs, anchorAt, waterUntil, now, id); }
  yieldPlanting(id, now) { this.stmt.yieldPlanting.run(now, id); }
  wildPlantingsOf(playerId) { return this.stmt.wildPlantingsOf.all(playerId); }
  countWildPlantings(playerId) { return this.stmt.wildPlantingsOf.all(playerId).length; }
  releasePlanting(id) { this.stmt.releasePlanting.run(id); }
  releasePlantingsOf(playerId) { this.stmt.releasePlantingsOf.run(playerId); }

  // -- Village project ----------------------------------------------------
  project(key, goal) {
    this.stmt.ensureProject.run(key, goal);
    return this.stmt.getProject.get(key);
  }
  addProjectTrip(projectId, playerId) {
    this.stmt.bumpProject.run(projectId);
    this.stmt.bumpContributor.run(projectId, playerId);
    return this.db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  }
  completeProject(projectId, now) { this.stmt.completeProject.run(now, projectId); }
  contributors(projectId) { return this.stmt.contributors.all(projectId); }

  // -- Seed pouch -----------------------------------------------------------
  // Nothing in the Vale comes from nothing: planting spends a seed the
  // player found — foraged from the wilds or dropped by a nuisance.
  seedCount(playerId, type) {
    const row = this.stmt.seedQty.get(playerId, type);
    return row ? row.qty : 0;
  }
  seedsOf(playerId) {
    return {
      sapling: this.seedCount(playerId, 'sapling'),
      garden: this.seedCount(playerId, 'garden'),
      flowers: this.seedCount(playerId, 'flowers'),
    };
  }
  addSeed(playerId, type, n = 1) {
    this.stmt.addSeed.run(playerId, type, n);
    return this.seedCount(playerId, type);
  }
  // Spend one seed; returns false when the pouch is empty (the UPDATE's
  // qty > 0 guard makes the spend atomic — no negative pouches).
  takeSeed(playerId, type) {
    return this.stmt.takeSeed.run(playerId, type).changes > 0;
  }

  // -- Stackables beyond seeds (arrows ride the same table) ----------------
  stackCount(playerId, item) {
    const row = this.stmt.seedQty.get(playerId, item);
    return row ? row.qty : 0;
  }
  addStack(playerId, item, n = 1) {
    this.stmt.addSeed.run(playerId, item, n);
    return this.stackCount(playerId, item);
  }
  takeStack(playerId, item, n = 1) {
    return this.stmt.takeStack.run(n, playerId, item, n).changes > 0;
  }
  // Remove a whole stack outright — the row goes, not just its
  // count, so nothing of it lingers in the pack at ×0.
  dropStack(playerId, item) {
    return this.stmt.dropStack.run(playerId, item).changes > 0;
  }

  // -- Remembered country (the Darkness) -------------------------------------
  seenOf(playerId) { return this.stmt.getSeen.all(playerId); }
  setSeen(playerId, townId, bits) { this.stmt.setSeen.run(playerId, townId, bits); }

  // -- Gear: unique possessed things ----------------------------------------
  addGear(def, { ownerId = null, townId = null } = {}) {
    const info = this.stmt.addGear.run(def, ownerId, townId);
    return this.stmt.gearById.get(Number(info.lastInsertRowid));
  }
  getGear(id) { return this.stmt.gearById.get(id) || null; }
  gearOf(playerId) { return this.stmt.gearOfPlayer.all(playerId); }
  chestGear(townId) { return this.stmt.gearOfTown.all(townId); }
  moveGearToPlayer(id, playerId) { this.stmt.moveGear.run(playerId, null, id); }
  moveGearToTown(id, townId) { this.stmt.moveGear.run(null, townId, id); }
  removeGear(id) { this.stmt.delGearById.run(id); }
  setEquipped(playerId, slot, itemId) {
    if (slot === 'weapon') this.stmt.setWeaponItem.run(itemId, playerId);
    else this.stmt.setArmorItem.run(itemId, playerId);
  }
  // The character sheet beyond standing: boons, waiting level-ups.
  setCharacter(playerId, { level, xp, renown, boons, pending, overflow }) {
    this.stmt.setCharacter.run(level, xp, renown, JSON.stringify(boons || []), pending || 0, overflow || 0, playerId);
  }
  // The Tending: pour into a town's total; the row is the record.
  addTending(townId, n) {
    this.stmt.addTending.run(n, townId);
    return this.allTowns().find((r) => r.id === townId) || null;
  }
  // Set a town's Tending outright — the world-migration carry: a
  // remade town keeps the Tending its people poured into it.
  setTending(townId, n) { this.stmt.setTending.run(n, townId); }

  markSpawned(playerId) { this.stmt.markSpawned.run(playerId); }

  // An acorn gathered from the growing world: the lifetime count and
  // the spendable pouch rise together. (Chest withdrawals raise only
  // the pouch — taking is not gathering.)
  gatherAcorn(playerId) {
    this.stmt.gatherAcorn.run(playerId);
    return this.stmt.getPlayer.get(playerId);
  }
  pouchAcorns(playerId) {
    const row = this.stmt.getPlayer.get(playerId);
    return row ? (row.acorn_pouch ?? row.acorns) : 0;
  }
  takePouchAcorn(playerId) { return this.stmt.takePouchAcorn.run(playerId).changes > 0; }
  givePouchAcorn(playerId) {
    this.stmt.givePouchAcorn.run(playerId);
    return this.pouchAcorns(playerId);
  }
  addPouchAcorns(playerId, n) {
    this.stmt.addPouchAcorns.run(n, playerId);
    return this.pouchAcorns(playerId);
  }
  clearPouchAcorns(playerId) {
    this.stmt.clearPouchAcorns.run(playerId);
  }

  // -- Fallen bundles ---------------------------------------------------------
  // What a death leaves behind: the hero's pouch goods on the ground
  // where they fell, under their name, until someone picks them up.
  addBundle(ownerId, ownerName, x, y, contents, now) {
    const info = this.stmt.addBundle.run(ownerId, ownerName, x, y, JSON.stringify(contents || {}), now ?? Date.now());
    return this.bundleById(Number(info.lastInsertRowid));
  }
  bundleById(id) {
    const row = this.db.prepare('SELECT * FROM bundles WHERE id = ?').get(id);
    return row ? { ...row, contents: JSON.parse(row.contents) } : null;
  }
  allBundles() {
    return this.stmt.allBundles.all().map((r) => ({ ...r, contents: JSON.parse(r.contents) }));
  }
  bundleAt(x, y) {
    const row = this.stmt.bundleAt.get(x, y);
    return row ? { ...row, contents: JSON.parse(row.contents) } : null;
  }
  removeBundle(id) { this.stmt.removeBundle.run(id); }
  delBundlesOf(ownerId) { this.stmt.delBundlesOf.run(ownerId); }

  // -- The world rebuild -------------------------------------------------------
  // The rebuild round (Dec 31, 2026) remade the world's shape. Every
  // row that describes the OLD country's shape is wiped in one
  // transaction so the new founding can write the new country in its
  // place: towns, plots, notables and their claims, the outer
  // towns' chest goods and ledgers (the Vale's own chest — town 1 —
  // keeps its goods and gifted gear, as the hero keeps his), every
  // hero's remembered country (seen_tiles), the homestead claims
  // (captured by the server first, re-claimed on the new plots),
  // every hero's saved standing-place (it pointed into the old
  // country), and the world_meta keys that hold the grid, the
  // darkness state, and the Vale's zones. Heroes themselves, their
  // packs and their gear are never touched — the server captures
  // the claims and plantings first and re-homes them onto the new
  // country before anything else reads the world.
  wipeWorldForRebuild() {
    this.db.transaction(() => {
      this.db.exec(`
        DELETE FROM plots;
        DELETE FROM notables;
        DELETE FROM notable_claims;
        DELETE FROM homesteads;
        DELETE FROM plantings;
        DELETE FROM seen_tiles;
        DELETE FROM chest_items WHERE town_id != 1;
        DELETE FROM chest_ledger WHERE town_id != 1;
        DELETE FROM towns;
        UPDATE players SET last_x = NULL, last_y = NULL;
        DELETE FROM world_meta WHERE key IN ('grid', 'w', 'h', 'dark', 'alphaPeace', 'zones', 'vale_zones', 'vale_features', 'vale_v2', 'vale_v3');
      `);
    })();
  }

  // -- The growing world ------------------------------------------------------
  worldMeta(key) {
    const row = this.stmt.worldMeta.get(key);
    return row ? row.value : null;
  }
  setWorldMeta(key, value) { this.stmt.setWorldMeta.run(key, String(value)); }
  getWorldMeta(key) { const r = this.db.prepare('SELECT value FROM world_meta WHERE key = ?').get(key); return r ? r.value : null; }
  addTown(t) {
    this.stmt.addTown.run(t.id, t.name, t.cx, t.cy, t.ox, t.oy, t.w, t.h, t.character, t.seed,
      t.chest_x, t.chest_y, t.board_x, t.board_y, t.road_x, t.road_y, t.created_at, t.created_for ?? null,
      t.tox ?? t.ox, t.toy ?? t.oy, t.tw ?? t.w, t.th ?? t.h);
    return this.allTowns().find((r) => r.id === t.id);
  }
  allTowns() { return this.stmt.allTowns.all(); }
  addPlot(plotId, townId, x, y) { this.stmt.addPlot.run(plotId, townId, x, y); }
  allPlots() { return this.stmt.allPlots.all(); }
  addNotable(townId, kind, name, x, y) {
    const info = this.stmt.addNotable.run(townId, kind, name, x, y);
    return this.stmt.allNotables.all().find((r) => r.id === Number(info.lastInsertRowid));
  }
  allNotables() { return this.stmt.allNotables.all(); }
  hasClaimedNotable(notableId, playerId) { return !!this.stmt.notableClaim.get(notableId, playerId); }
  claimNotable(notableId, playerId) { this.stmt.addNotableClaim.run(notableId, playerId); }

  // -- Community chest ---------------------------------------------------------
  // Each town's chest holds its own goods. Giving and taking are
  // guarded updates, so a chest can never go below empty and a pouch
  // can never spend what it does not hold.
  // Item 48, stage B: cuttings and provenance.
  stacksLike(playerId, prefix) {
    return this.db.prepare('SELECT item, qty, gift_from FROM inventory WHERE player_id = ? AND item LIKE ? AND qty > 0 ORDER BY item')
      .all(playerId, prefix + '%');
  }

  stackGiftFrom(playerId, item) {
    const row = this.db.prepare('SELECT gift_from FROM inventory WHERE player_id = ? AND item = ?').get(playerId, item);
    return row ? (row.gift_from || null) : null;
  }

  setStackGiftFrom(playerId, item, name) {
    this.db.prepare('UPDATE inventory SET gift_from = ? WHERE player_id = ? AND item = ?').run(name, playerId, item);
  }

  chestCuttings(townId) {
    return this.db.prepare("SELECT item, qty FROM chest_items WHERE town_id = ? AND item LIKE 'cut:%' AND qty > 0 ORDER BY item")
      .all(townId);
  }

  lastGiverOf(townId, item) {
    const row = this.db.prepare("SELECT player_name FROM chest_ledger WHERE town_id = ? AND item = ? AND kind = 'gave' ORDER BY id DESC LIMIT 1")
      .get(townId, item);
    return row ? row.player_name : null;
  }

  chestCount(townId, item) {
    const row = this.stmt.chestQty.get(townId, item);
    return row ? row.qty : 0;
  }
  chestContents(townId) {
    return {
      sapling: this.chestCount(townId, 'sapling'),
      garden: this.chestCount(townId, 'garden'),
      flowers: this.chestCount(townId, 'flowers'),
      acorn: this.chestCount(townId, 'acorn'),
      berries: this.chestCount(townId, 'berries'),
      blooms: this.chestCount(townId, 'blooms'),
      herbs: this.chestCount(townId, 'herbs'),
      honeycomb: this.chestCount(townId, 'honeycomb'),
    };
  }
  chestGive(townId, item, n = 1) {
    this.stmt.chestAdd.run(townId, item, n);
    return this.chestCount(townId, item);
  }
  chestTake(townId, item) { return this.stmt.chestTake.run(townId, item).changes > 0; }
  chestLedgerAdd(townId, playerId, playerName, item, qty, kind, at) {
    this.stmt.chestLedgerAdd.run(townId, playerId, playerName, item, qty, kind, at);
  }
  chestLedgerRecent(townId, n = 8) { return this.stmt.chestLedger.all(townId, n); }
  chestStandingToday(playerId, day) {
    const row = this.stmt.chestStandingDay.get(playerId, day);
    return row ? row.amount : 0;
  }
  addChestStanding(playerId, day, amount) { this.stmt.chestStandingAdd.run(playerId, day, amount); }

  transaction(fn) { return this.db.transaction(fn)(); }

  // -- The last place stood ---------------------------------------------------
  // A hero returns to where they left the world. Two numbers, kept
  // with the hero's row; nothing about the path between places.
  setLastPos(playerId, x, y) { this.stmt.setLastPos.run(x, y, playerId); }

  // -- The refresh bridge -----------------------------------------------------
  // One row per hero: the hash of the token that lets a refreshed
  // page rejoin its own session, the passkey it belongs to, the
  // moment the next presence proof falls due (the cadence anchor a
  // resume must never move), and the moment the bridge itself
  // expires. Issuing replaces the row — that replacement IS the
  // rotation: the previous token dies the moment a new one is born.
  setResume(playerId, credId, tokenHash, nextPulseAt, expiresAt) {
    this.stmt.setResume.run(playerId, credId, tokenHash, nextPulseAt, expiresAt);
  }
  resumeByHash(tokenHash) { return this.stmt.getResumeByHash.get(tokenHash) || null; }
  touchResume(playerId, nextPulseAt, expiresAt) { this.stmt.touchResume.run(nextPulseAt, expiresAt, playerId); }
  delResume(playerId) { this.stmt.delResume.run(playerId); }

  // -- Self-delete ---------------------------------------------------------------
  // A hero erases themselves: every row keyed to them, across every
  // table, in one transaction — one exception, by the sponsor law:
  // their sponsored notices stay (see the note in the sweep). Their
  // homestead's plot returns to the pool (its plantings go with it);
  // gear they gifted to a chest stays the town's; towns they founded
  // keep standing, founder unnamed.
  deletePlayer(playerId) {
    this.db.transaction(() => {
      const hs = this.stmt.homesteadByOwner.get(playerId);
      if (hs) this.stmt.delPlantingsOfPlot.run(hs.plot_id);
      // Wild plantings outlive their planter: the plant stays in the
      // ground as wild growth, the planter's mark taken off it.
      this.stmt.releasePlantingsOf.run(playerId);
      this.stmt.delHomestead.run(playerId);
      this.stmt.delResumeRow.run(playerId);
      this.stmt.delCredentials.run(playerId);
      this.stmt.delInventory.run(playerId);
      this.stmt.delGear.run(playerId);
      this.stmt.delChestLedger.run(playerId);
      this.stmt.delChestStanding.run(playerId);
      this.stmt.delNotableClaims.run(playerId);
      // Sponsored notices are NOT swept: a live notice was bought
      // for good and is its sponsor's property, not the hero's —
      // it stays on the board, under the author name it carries
      // (kept as text on the notice itself), with its reader
      // counts, whether the hero restarts, is deleted, or plays
      // on. Nothing about a hero's fate may hold a notice hostage,
      // and no notice may vanish for a hero's leaving.
      this.stmt.delSeen.run(playerId);
      this.stmt.delContributors.run(playerId);
      this.stmt.delBundlesOf.run(playerId);
      this.stmt.nullTownFounder.run(playerId);
      this.stmt.delPlayer.run(playerId);
    })();
  }

  // -- Start over ---------------------------------------------------------------
  // The same sweep as deletePlayer, in the same order, with ONE
  // difference: the credential row survives. The hero is gone in
  // every particular; the passkey remains, pointing at a chair that
  // is no longer there, until the recreate ceremony re-points it at
  // the fresh hero (rebindCredential). Gear already gifted to a
  // chest stays the town's, exactly as in a delete.
  restartPlayer(playerId) {
    // The credential needs care: credentials.player_id points at
    // the hero being swept, and the table's ON DELETE CASCADE would
    // take the credential down with the player row. So foreign-key
    // checks are lifted for this one transaction only
    // (better-sqlite3 is synchronous — nothing interleaves), the
    // credential row survives untouched, briefly pointing at a hero
    // who is gone, until the recreate ceremony rebinds it. The
    // sweep names every keyed row explicitly, exactly as
    // deletePlayer does, so nothing leans on the resting cascades.
    this.db.pragma('foreign_keys = OFF');
    try {
      this.db.transaction(() => {
        const hs = this.stmt.homesteadByOwner.get(playerId);
        if (hs) this.stmt.delPlantingsOfPlot.run(hs.plot_id);
        this.stmt.releasePlantingsOf.run(playerId);
        this.stmt.delHomestead.run(playerId);
        this.stmt.delResumeRow.run(playerId);
        this.stmt.delInventory.run(playerId);
        this.stmt.delGear.run(playerId);
        this.stmt.delChestLedger.run(playerId);
        this.stmt.delChestStanding.run(playerId);
        this.stmt.delNotableClaims.run(playerId);
        // Sponsored notices survive a start-over exactly as they
        // survive a delete — see deletePlayer above.
        this.stmt.delSeen.run(playerId);
        this.stmt.delContributors.run(playerId);
        this.stmt.delBundlesOf.run(playerId);
        this.stmt.nullTownFounder.run(playerId);
        this.stmt.delPlayer.run(playerId);
      })();
    } finally {
      this.db.pragma('foreign_keys = ON');
    }
  }

  // Point a surviving credential at a new hero (the recreate finish).
  rebindCredential(credId, playerId) {
    this.stmt.rebindCredential.run(playerId, credId);
  }

  // -- Notice board ---------------------------------------------------------
  // The sponsored pipeline: pending_review → payment_requested →
  // live, with rejected as the author's other word. A live notice
  // runs FOR GOOD (Daniel's ruling, Dec 31, 2026): one payment, no
  // expiry — run_until stays only as a fossil column, NULL for
  // every notice that goes live now. A notice reaches the board
  // only when payment has landed — by the author's mark, or by
  // Stripe's webhook saying the same thing. The name a notice
  // carries is its author, kept as its own fact and shown with it.
  addAd(playerId, playerName, contact, text, now) {
    const info = this.stmt.addAd.run(playerId, playerName, playerName, contact ?? null, text, now);
    return this.stmt.getAd.get(Number(info.lastInsertRowid));
  }
  pendingAdCount(playerId) { return this.stmt.pendingAdCount.get(playerId).n; }
  pendingContactCount(contact) { return this.stmt.pendingContactCount.get(contact).n; }
  pendingReviewTotal() { return this.stmt.pendingReviewTotal.get().n; }
  pendingAds() { return this.stmt.pendingAds.all(); }
  adsByStatus(status) { return this.stmt.adsByStatus.all(status); }
  liveAds() { return this.stmt.liveAds.all(); }
  recentAds() { return this.stmt.recentAds.all(); }
  getAd(id) { return this.stmt.getAd.get(id) || null; }
  adRequestPayment(id, decidedAt) { this.stmt.adRequestPayment.run(decidedAt, id); return this.getAd(id); }
  adSetSession(id, sessionId, url) { this.stmt.adSetSession.run(sessionId, url, id); return this.getAd(id); }
  adPaid(id, paidAt) { this.stmt.adPaid.run(paidAt, id); return this.getAd(id); }
  setStatsToken(id, token) { this.stmt.setStatsToken.run(token, id); return this.getAd(id); }
  adByToken(token) { return this.stmt.adByToken.get(token) || null; }
  bumpImpression(adId, day) { this.stmt.bumpImpression.run(adId, day); }
  impressionsFor(adId) { return this.stmt.impressionsFor.all(adId); }
  impressionsTotal(adId) { return this.stmt.impressionsTotal.get(adId).n; }
  adReject(id, decidedAt) { this.stmt.adReject.run(decidedAt, id); return this.getAd(id); }
  decideAd(id, status, decidedAt, runUntil) {
    this.stmt.decideAd.run(status, decidedAt, runUntil, id);
    return this.getAd(id);
  }

  close() {
    this.db.close();
  }
}

module.exports = { Store };

'use strict';
// SQLite persistence (better-sqlite3), mirroring MyCashDot's shape:
// one database file, players keyed by their WebAuthn credential.
// Long-lived facts live here: players and their standing/gear, who owns
// which homestead and what is planted in it (growth is computed from
// stored timestamps — the Vale grows while you are away), the village
// project's progress and contributors, and notice-board submissions.
// Sessions, tickets and challenges are deliberately in-memory only.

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
        player_id    INTEGER NOT NULL,
        player_name  TEXT NOT NULL,                -- snapshot at submission time
        text         TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
        submitted_at INTEGER NOT NULL,
        decided_at   INTEGER,
        run_until    INTEGER                        -- approved ads run until this ms epoch
      );
    `);
    const P = (sql) => this.db.prepare(sql);
    this.stmt = {
      createPlayer: P('INSERT INTO players (name, color, class) VALUES (?, ?, ?)'),
      addCredential: P('INSERT INTO credentials (id, player_id, jwk, sign_count) VALUES (?, ?, ?, ?)'),
      getCredential: P('SELECT * FROM credentials WHERE id = ?'),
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
      plantingsByPlot: P('SELECT * FROM plantings WHERE plot_id = ? ORDER BY id'),
      allPlantings: P('SELECT * FROM plantings ORDER BY id'),
      countPlantings: P('SELECT COUNT(*) AS n FROM plantings WHERE plot_id = ?'),
      removePlanting: P('DELETE FROM plantings WHERE id = ?'),
      waterPlanting: P('UPDATE plantings SET water_bonus_ms = water_bonus_ms + ?, last_watered_at = ? WHERE id = ?'),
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
      addAd: P('INSERT INTO ad_submissions (player_id, player_name, text, submitted_at) VALUES (?, ?, ?, ?)'),
      pendingAdCount: P("SELECT COUNT(*) AS n FROM ad_submissions WHERE player_id = ? AND status = 'pending'"),
      pendingAds: P("SELECT * FROM ad_submissions WHERE status = 'pending' ORDER BY id"),
      liveAds: P("SELECT * FROM ad_submissions WHERE status = 'approved' AND run_until > ? ORDER BY id"),
      recentAds: P('SELECT * FROM ad_submissions ORDER BY id DESC LIMIT 50'),
      getAd: P('SELECT * FROM ad_submissions WHERE id = ?'),
      decideAd: P('UPDATE ad_submissions SET status = ?, decided_at = ?, run_until = ? WHERE id = ?'),
    };
  }

  createPlayer(name, color, cls) {
    const info = this.stmt.createPlayer.run(name, color, cls);
    return this.stmt.getPlayer.get(info.lastInsertRowid);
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
  plantingsByPlot(plotId) { return this.stmt.plantingsByPlot.all(plotId); }
  allPlantings() { return this.stmt.allPlantings.all(); }
  countPlantings(plotId) { return this.stmt.countPlantings.get(plotId).n; }
  removePlanting(id) { this.stmt.removePlanting.run(id); }
  waterPlanting(id, bonusMs, now) { this.stmt.waterPlanting.run(bonusMs, now, id); }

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

  // -- Notice board ---------------------------------------------------------
  addAd(playerId, playerName, text, now) {
    const info = this.stmt.addAd.run(playerId, playerName, text, now);
    return this.stmt.getAd.get(info.lastInsertRowid);
  }
  pendingAdCount(playerId) { return this.stmt.pendingAdCount.get(playerId).n; }
  pendingAds() { return this.stmt.pendingAds.all(); }
  liveAds(now) { return this.stmt.liveAds.all(now); }
  recentAds() { return this.stmt.recentAds.all(); }
  getAd(id) { return this.stmt.getAd.get(id) || null; }
  decideAd(id, status, decidedAt, runUntil) {
    this.stmt.decideAd.run(status, decidedAt, runUntil, id);
    return this.getAd(id);
  }

  close() {
    this.db.close();
  }
}

module.exports = { Store };

'use strict';

const { randomUUID } = require('node:crypto');
const { db } = require('./db');
const { roleBadges, ownerUsername } = require('./auth');
const { progressForXp, registeredLevelCap } = require('./progression-policy');
const { STORED_PLAY_STATUS_VALUES, UI_LOCALE } = require('./constants');

const FEED_DAYS = 30;
const ANNOUNCEMENT_TITLE_MAX_LENGTH = 120;
const ANNOUNCEMENT_BODY_MAX_LENGTH = 4_000;
const JOIN_TEMPLATES = [
  '{name} plugged in a new controller. Welcome aboard.',
  'A new save slot flickers to life: {name}.',
  '{name} entered the Kat·a·log. The backlog grows stronger.',
  'Achievement unlocked: {name} joined the party.',
  '{name} found the hidden menu. Welcome in.',
  'A fresh cartridge clicks into place. Hello, {name}.',
  '{name} spawned at the collection terminal.',
  'New player detected: {name}. No tutorial required.',
  '{name} crossed the start screen and into the Kat·a·log.',
  'The signal gained a new curator: {name}.',
];
const LEVEL_TEMPLATES = [
  '{name} hit LV {level}. Save point reached.',
  'Level-up protocol complete: {name} is now LV {level}.',
  '{name} just gained enough XP for LV {level}.',
  'The arcade lights up: {name} reached LV {level}.',
  'LV {level} unlocked for {name}. Keep the run alive.',
  '{name} powered through to LV {level}.',
  'Progress bar filled. {name} is LV {level}.',
  '{name} found another level: LV {level}.',
  'Signal boost: {name} advanced to LV {level}.',
  '{name} is now operating at LV {level}.',
];

const CREW_JOIN_TEMPLATES = [
  '{name} joined a Crew.',
  '{name} found a Crew to roll with.',
  '{name} took a seat on a Crew.',
  '{name} signed on with a Crew.',
  '{name} brought their controller to a Crew.',
  '{name} teamed up with a Crew.',
  '{name} jumped into co-op with a Crew.',
  '{name} stocked up on snacks and joined a Crew.',
  '{name} picked a Crew for the next round.',
  '{name} now has a Crew in their corner.',
];

const templateTable = (name) => `CREATE TABLE ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('join', 'level_up', 'crew_join')),
  template TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  UNIQUE(type, template)
)`;
const eventTable = (name, templates) => `CREATE TABLE ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('join', 'level_up', 'catalogue_contribution', 'crew_join', 'game_rating', 'game_status')),
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  game_id INTEGER REFERENCES games(id) ON DELETE SET NULL,
  event_ref TEXT NOT NULL DEFAULT '',
  template_id INTEGER REFERENCES ${templates}(id) ON DELETE SET NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(type, user_id, game_id)
)`;

db.exec(`
  ${templateTable('IF NOT EXISTS activity_templates')};
  ${eventTable('IF NOT EXISTS activity_events', 'activity_templates')};
  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    is_draft INTEGER NOT NULL DEFAULT 1 CHECK (is_draft IN (0, 1)),
    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_announcements_published ON announcements(is_draft, pinned, published_at DESC);
`);
const activityColumns = db.pragma('table_info(activity_events)').map(column => column.name);
if (!activityColumns.includes('event_ref')) db.exec("ALTER TABLE activity_events ADD COLUMN event_ref TEXT NOT NULL DEFAULT ''");
const schema = db.prepare("SELECT sql FROM sqlite_master WHERE name='activity_events'").pluck().get();
if (!schema.includes("'game_status'")) {
  db.transaction(() => {
    const sequences = db.prepare("SELECT name,seq FROM sqlite_sequence WHERE name IN ('activity_events','activity_templates')").all();
    db.exec(`
      ${templateTable('activity_templates_next')};
      ${eventTable('activity_events_next', 'activity_templates_next')};
      INSERT INTO activity_templates_next SELECT id,type,template,active FROM activity_templates;
      INSERT INTO activity_events_next(id,type,user_id,game_id,event_ref,template_id,data_json,created_at)
        SELECT id,type,user_id,game_id,event_ref,template_id,data_json,created_at FROM activity_events;
      DROP TABLE activity_events;
      DROP TABLE activity_templates;
      ALTER TABLE activity_templates_next RENAME TO activity_templates;
      ALTER TABLE activity_events_next RENAME TO activity_events;
    `);
    const clearSequence = db.prepare('DELETE FROM sqlite_sequence WHERE name=?');
    const restoreSequence = db.prepare('INSERT INTO sqlite_sequence(name,seq) VALUES (?,?)');
    for (const {name,seq} of sequences) {
      clearSequence.run(name);
      restoreSequence.run(name,seq);
    }
  })();
}
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_activity_events_recent ON activity_events(created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_activity_events_once ON activity_events(type, user_id, event_ref);
`);

const insertTemplate = db.prepare('INSERT OR IGNORE INTO activity_templates(type, template) VALUES (?, ?)');
for (const template of JOIN_TEMPLATES) insertTemplate.run('join', template);
for (const template of LEVEL_TEMPLATES) insertTemplate.run('level_up', template);
for (const template of CREW_JOIN_TEMPLATES) insertTemplate.run('crew_join', template);

function templateFor(type) { return db.prepare('SELECT id FROM activity_templates WHERE type=? AND active=1 ORDER BY RANDOM() LIMIT 1').get(type)?.id || null; }
function write(type, { userId = null, gameId = null, ref = '', templateId = null, data = {}, createdAt = null } = {}) {
  const result = db.prepare(`INSERT OR IGNORE INTO activity_events(type, user_id, game_id, event_ref, template_id, data_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`).run(type, userId, gameId, String(ref), templateId, JSON.stringify(data), createdAt);
  return Boolean(result.changes);
}
function recordJoin(userId) { return write('join', { userId, ref: 'joined', templateId: templateFor('join') }); }
function recordCrewJoin(userId, invitationId, createdAt) {
  return write('crew_join', { userId, ref: `accept:${invitationId}`, templateId: templateFor('crew_join'), createdAt });
}
function recordLevelUp(userId, level, title, previousTitle) {
  return write('level_up', { userId, ref: `level:${level}`, templateId: templateFor('level_up'), data: { level, title, titleGained: Boolean(title && title !== previousTitle) } });
}
function recordContribution(userId, gameId) { return write('catalogue_contribution', { userId, gameId, ref: `game:${gameId}` }); }
function recordGameRating(userId, gameId, createdAt = null) {
  const refs = db.prepare(`SELECT activity.event_ref AS priorRef, entry.id AS releaseId
    FROM games game
    LEFT JOIN catalogue_game_links link ON link.game_id=game.id
    LEFT JOIN catalogue_entries entry ON entry.id=link.catalogue_id AND entry.status='public'
    LEFT JOIN activity_events activity ON activity.type='game_rating' AND activity.user_id=?
      AND activity.event_ref='game:' || game.id
    WHERE game.id=?`).get(userId, gameId);
  if (!refs || refs.priorRef) return false;
  const ref = refs.releaseId ? `release:${refs.releaseId}` : `game:${gameId}`;
  return write('game_rating', { userId, ref, createdAt });
}
function recordGameStatus(userId, gameId, playStatus) {
  if (!STORED_PLAY_STATUS_VALUES.includes(playStatus)) return false;
  return write('game_status', { userId, ref: `game:${gameId}:${randomUUID()}`, data: { playStatus } });
}

const backfillGameRatings = db.transaction(() => {
  const migration = 'signal-game-rating-history-v1';
  if (db.prepare('SELECT 1 FROM runtime_settings WHERE key=?').get(migration)) return 0;
  const history = db.prepare(`SELECT progression.user_id AS userId, state.game_id AS gameId, progression.created_at AS createdAt
    FROM progression_events progression
    JOIN game_player_state state ON state.game_id=CAST(progression.ref AS INTEGER) AND state.user_id=progression.user_id
    JOIN users ON users.id=progression.user_id
    WHERE progression.event='rating_added' AND progression.created_at>=datetime('now', ?)
      AND state.rating IS NOT NULL AND state.hidden=0 AND users.hide_from_activity=0
    ORDER BY progression.created_at, progression.id`).all(`-${FEED_DAYS} days`);
  let count = 0;
  for (const row of history) if (recordGameRating(row.userId, row.gameId, row.createdAt)) count++;
  db.prepare("INSERT INTO runtime_settings(key,value) VALUES (?,CURRENT_TIMESTAMP)").run(migration);
  return count;
});
const backfillGameStatuses = db.transaction(() => {
  const migration = 'signal-game-status-history-v1';
  if (db.prepare('SELECT 1 FROM runtime_settings WHERE key=?').get(migration)) return 0;
  const history = db.prepare(`SELECT e.id, e.user_id AS userId, g.id AS gameId, e.created_at AS createdAt,
      CASE e.event WHEN 'playing_started' THEN 'playing' ELSE 'completed' END AS playStatus
    FROM progression_events e
    JOIN games g ON g.id=CAST(e.ref AS INTEGER) AND e.ref=CAST(g.id AS TEXT)
    JOIN game_player_state ps ON ps.game_id=g.id AND ps.user_id=e.user_id AND ps.hidden=0
    JOIN users u ON u.id=e.user_id AND u.hide_from_activity=0
    LEFT JOIN catalogue_game_links link ON link.game_id=g.id
    LEFT JOIN catalogue_entries release ON release.id=link.catalogue_id AND release.status='public'
    WHERE e.event IN ('playing_started', 'game_completed') AND e.created_at>=datetime('now', ?)
      AND (g.user_id=e.user_id OR release.id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1 FROM activity_events a WHERE a.type='game_status' AND a.user_id=e.user_id
          AND a.event_ref LIKE 'game:' || g.id || ':%' AND a.created_at=e.created_at
          AND json_extract(a.data_json, '$.playStatus')=
            CASE e.event WHEN 'playing_started' THEN 'playing' ELSE 'completed' END
      )
    ORDER BY e.created_at,e.id`).all(`-${FEED_DAYS} days`);
  let count = 0;
  for (const { id, userId, gameId, createdAt, playStatus } of history) {
    if (write('game_status', { userId, ref: `game:${gameId}:history:${id}`, data: { playStatus }, createdAt })) count++;
  }
  db.prepare("INSERT INTO runtime_settings(key,value) VALUES (?,CURRENT_TIMESTAMP)").run(migration);
  return count;
});
function backfillContributions() {
  const rows = db.prepare(`SELECT submitted_by_user_id AS userId, source_game_id AS gameId, published_at AS publishedAt
    FROM catalogue_entries WHERE status='public' AND submitted_by_user_id IS NOT NULL AND source_game_id IS NOT NULL`).all();
  const insert = db.prepare(`INSERT OR IGNORE INTO activity_events(type, user_id, game_id, event_ref, data_json, created_at)
    VALUES ('catalogue_contribution', ?, ?, ?, '{}', COALESCE(?, CURRENT_TIMESTAMP))`);
  let recorded = 0;
  for (const row of rows) if (insert.run(row.userId, row.gameId, `game:${row.gameId}`, row.publishedAt).changes) recorded++;
  return recorded;
}
function backfillLevelUps() {
  const rows = db.prepare(`SELECT user_id AS userId, amount, created_at AS createdAt
    FROM progression_events ORDER BY user_id, created_at, id`).all();
  const insert = db.prepare(`INSERT OR IGNORE INTO activity_events(type, user_id, event_ref, template_id, data_json, created_at)
    VALUES ('level_up', ?, ?, ?, ?, ?)`);
  let userId = null; let xp = 0; let recorded = 0;
  const levelCap = registeredLevelCap(db);
  for (const row of rows) {
    if (row.userId !== userId) { userId = row.userId; xp = 0; }
    const before = progressForXp(xp, levelCap); xp += Number(row.amount) || 0;
    const after = progressForXp(xp, levelCap);
    for (let level = before.level + 1; level <= after.level; level++) {
      const current = progressForXp((level * (level + 1) * 1000) / 2, levelCap);
      const previous = progressForXp(((level - 1) * level * 1000) / 2, levelCap);
      const result = insert.run(row.userId, `level:${level}`, templateFor('level_up'), JSON.stringify({ level, title: current.title, titleGained: current.title !== previous.title }), row.createdAt);
      recorded += result.changes;
    }
  }
  return recorded;
}
function parseData(value) { try { return JSON.parse(value || '{}'); } catch { return {}; } }
function cleanAnnouncementValue(value, limit, label) {
  const clean = String(value || '').trim();
  if (!clean) throw new Error(`${label} is required.`);
  if (clean.length > limit) throw new Error(`${label} must be ${limit.toLocaleString(UI_LOCALE)} characters or fewer.`);
  return clean;
}
function announcementRow(row) {
  if (!row) return null;
  return { id: Number(row.id), title: row.title, body: row.body, draft: Boolean(row.is_draft), pinned: Boolean(row.pinned), createdAt: row.created_at, publishedAt: row.published_at || null };
}
function createAnnouncement(input = {}) {
  const title = cleanAnnouncementValue(input.title, ANNOUNCEMENT_TITLE_MAX_LENGTH, 'Title');
  const body = cleanAnnouncementValue(input.body, ANNOUNCEMENT_BODY_MAX_LENGTH, 'Body');
  const result = db.prepare('INSERT INTO announcements(title, body) VALUES (?, ?)').run(title, body);
  return announcementRow(db.prepare('SELECT * FROM announcements WHERE id=?').get(result.lastInsertRowid));
}
function updateAnnouncement(id, input = {}) {
  const title = cleanAnnouncementValue(input.title, ANNOUNCEMENT_TITLE_MAX_LENGTH, 'Title');
  const body = cleanAnnouncementValue(input.body, ANNOUNCEMENT_BODY_MAX_LENGTH, 'Body');
  const result = db.prepare('UPDATE announcements SET title=?, body=? WHERE id=?').run(title, body, Number(id));
  return result.changes ? announcementRow(db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id))) : null;
}
function publishAnnouncement(id) {
  const result = db.prepare("UPDATE announcements SET is_draft=0, published_at=CURRENT_TIMESTAMP WHERE id=? AND is_draft=1").run(Number(id));
  return result.changes ? announcementRow(db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id))) : null;
}
function unpublishAnnouncement(id) {
  const result = db.prepare('UPDATE announcements SET is_draft=1, pinned=0, published_at=NULL WHERE id=? AND is_draft=0').run(Number(id));
  return result.changes ? announcementRow(db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id))) : null;
}
const pinAnnouncement = db.transaction(id => {
  const target = db.prepare('SELECT * FROM announcements WHERE id=? AND is_draft=0').get(Number(id));
  if (!target) return null;
  db.prepare('UPDATE announcements SET pinned=0 WHERE pinned=1').run();
  db.prepare('UPDATE announcements SET pinned=1 WHERE id=?').run(Number(id));
  return announcementRow(db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id)));
});
function unpinAnnouncement(id) {
  const result = db.prepare('UPDATE announcements SET pinned=0 WHERE id=? AND pinned=1').run(Number(id));
  return result.changes ? announcementRow(db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id))) : null;
}
function deleteAnnouncement(id) { return db.prepare('DELETE FROM announcements WHERE id=?').run(Number(id)).changes > 0; }
function listAnnouncements() { return db.prepare('SELECT * FROM announcements ORDER BY pinned DESC, COALESCE(published_at, created_at) DESC, id DESC').all().map(announcementRow); }
function feedAnnouncement(row) { return { ...announcementRow(row), type: 'announcement', createdAt: row.published_at }; }
function list(limit = null) {
  const take = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 0;
  const query = `WITH activity_rows AS (
    SELECT a.id, a.type, a.game_id AS gameId, a.data_json AS dataJson, a.created_at AS createdAt,
      u.username, u.avatar_path AS avatarPath, u.is_sidekick AS sidekick,
      CASE WHEN u.public_profile=1 AND u.admin_locked=0 THEN 1 ELSE 0 END AS publicProfile,
      COALESCE(up.xp, 0) AS userXp,
      t.template, COALESCE(r.title,c.title,g.title) AS gameTitle, COALESCE(r.slug,c.slug) AS gameSlug,
      COALESCE(r.platform,c.platform,g.platform) AS gamePlatform, COALESCE(r.pegi,c.pegi) AS gamePegi,
      COALESCE(r.cover_url,c.cover_url) AS coverUrl,
      CASE WHEN g.id IS NOT NULL THEN ps_game.rating WHEN r.id IS NOT NULL THEN (
        SELECT ps.rating FROM catalogue_game_links link
        JOIN game_player_state ps ON ps.game_id=link.game_id AND ps.user_id=a.user_id
        WHERE link.catalogue_id=r.id AND ps.rating IS NOT NULL AND ps.hidden=0
        ORDER BY ps.updated_at DESC, ps.game_id DESC LIMIT 1
      ) END AS gameRating,
      CASE WHEN ps_game.game_id IS NOT NULL AND (g.user_id=a.user_id OR r.id IS NOT NULL)
        THEN json_extract(a.data_json, '$.playStatus') END AS gamePlayStatus
    FROM activity_events a
    LEFT JOIN users u ON u.id=a.user_id
    LEFT JOIN user_progression up ON up.user_id=a.user_id
    LEFT JOIN activity_templates t ON t.id=a.template_id
    LEFT JOIN catalogue_entries c ON c.source_game_id=a.game_id AND c.status='public'
    LEFT JOIN games g ON a.type IN ('game_rating', 'game_status') AND a.event_ref LIKE 'game:%'
      AND g.id=CAST(substr(a.event_ref, 6) AS INTEGER)
    LEFT JOIN game_player_state ps_game ON ps_game.game_id=g.id AND ps_game.user_id=a.user_id AND ps_game.hidden=0
    LEFT JOIN catalogue_game_links rating_link ON rating_link.game_id=g.id
    LEFT JOIN catalogue_entries r ON a.type IN ('game_rating', 'game_status') AND r.status='public'
      AND r.id=CASE WHEN g.id IS NOT NULL THEN rating_link.catalogue_id
                    WHEN a.event_ref LIKE 'release:%' THEN CAST(substr(a.event_ref, 9) AS INTEGER) END
    WHERE a.created_at >= datetime('now', ?) AND COALESCE(u.hide_from_activity, 0)=0
      AND (a.type <> 'catalogue_contribution' OR c.id IS NOT NULL)
  )
  SELECT * FROM activity_rows
  WHERE (type <> 'game_rating' OR gameRating IS NOT NULL)
    AND (type <> 'game_status' OR gamePlayStatus IS NOT NULL)
  ORDER BY createdAt DESC, id DESC${take ? ' LIMIT ?' : ''}`;
  const rows = db.prepare(query).all(`-${FEED_DAYS} days`, ...(take ? [take] : []));
  const badgeOwner = ownerUsername();
  const levelCap = registeredLevelCap(db);
  return rows.map(row => {
    const progression = progressForXp(row.userXp, levelCap);
    return { id: row.id, type: row.type, username: row.username || 'Unknown curator', avatarUrl: row.avatarPath ? `/avatars/${row.avatarPath}` : null,
      publicProfile: Boolean(row.publicProfile), badges: roleBadges(row.username, badgeOwner,row.sidekick),
      userLevel: progression.level, userTitle: progression.title, template: row.template || '', gameTitle: row.gameTitle || '', gameSlug: row.gameSlug || '', gamePlatform: row.gamePlatform || '', gamePegi: row.gamePegi == null ? null : Number(row.gamePegi), coverUrl: row.coverUrl || '', createdAt: row.createdAt, ...parseData(row.dataJson),
      ...(row.type === 'game_rating' ? { gameRating: row.gameRating } : {}) };
  });
}

function feed() {
  const pinned = db.prepare('SELECT * FROM announcements WHERE is_draft=0 AND pinned=1 LIMIT 1').get();
  const announcements = db.prepare(`SELECT * FROM announcements
    WHERE is_draft=0 AND pinned=0 AND (published_at >= datetime('now', ?) OR id=(
      SELECT id FROM announcements WHERE is_draft=0 AND pinned=0 ORDER BY published_at DESC, id DESC LIMIT 1
    )) ORDER BY published_at DESC, id DESC`).all(`-${FEED_DAYS} days`)
    .map((row, index) => ({ ...feedAnnouncement(row), featured: index === 0 }));
  const entries = [...list(), ...announcements].sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)) || Number(right.id) - Number(left.id));
  return { entries, pinned: pinned ? feedAnnouncement(pinned) : null };
}

module.exports = { FEED_DAYS, ANNOUNCEMENT_BODY_MAX_LENGTH, ANNOUNCEMENT_TITLE_MAX_LENGTH, backfillContributions, backfillGameRatings, backfillGameStatuses, backfillLevelUps, createAnnouncement, deleteAnnouncement, feed, list, listAnnouncements, pinAnnouncement, publishAnnouncement, recordContribution, recordCrewJoin, recordGameRating, recordGameStatus, recordJoin, recordLevelUp, unpinAnnouncement, unpublishAnnouncement, updateAnnouncement };

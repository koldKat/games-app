const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dbPath = path.join('/tmp', `games-activity-test-${process.pid}.db`);
process.env.DB_PATH = dbPath;
const data = require('../server/db');
const { createKatalogStore } = require('../server/katalog-store');
createKatalogStore(data.db);
const activity = require('../server/activity');
const auth = require('../server/auth');

test.after(() => { data.db.close(); for (const suffix of ['', '-shm', '-wal']) fs.rmSync(`${dbPath}${suffix}`, { force: true }); });

test('activity templates are database-backed and joins respect the global hide setting', async () => {
  assert.equal(data.db.prepare("SELECT COUNT(*) count FROM activity_templates WHERE type='join'").get().count, 10);
  assert.equal(data.db.prepare("SELECT COUNT(*) count FROM activity_templates WHERE type='level_up'").get().count, 10);
  assert.equal(data.db.prepare("SELECT COUNT(*) count FROM activity_templates WHERE type='crew_join'").get().count, 10);
  const user = await auth.register('signal_user', 'password-one');
  assert.equal(activity.recordJoin(user.id), true);
  assert.equal(activity.recordJoin(user.id), false);
  assert.equal(activity.list().find(entry => entry.type === 'join')?.username, 'signal_user');
  await auth.updateAccount(user.id, { currentPassword: 'password-one', hideFromActivity: true });
  assert.equal(activity.list().some(entry => entry.username === 'signal_user'), false);
});

test('Crew joins use the original timestamp and never expose the Crew', async () => {
  const user = await auth.register('crew_history', 'password-crew');
  const timestamp = new Date(Date.now() - 86400000).toISOString().slice(0, 19).replace('T', ' ');
  assert.equal(activity.recordCrewJoin(user.id, 123, timestamp), true);
  assert.equal(activity.recordCrewJoin(user.id, 123), false);
  const entry = activity.feed().entries.find(item => item.type === 'crew_join');
  assert.equal(entry.username, user.username);
  assert.equal(entry.createdAt, timestamp);
  for (const field of ['crewId', 'crewName', 'members', 'invitationId']) assert.equal(entry[field], undefined);
  await auth.updateAccount(user.id, { currentPassword: 'password-crew', hideFromActivity: true });
  assert.equal(activity.feed().entries.some(item => item.type === 'crew_join'), false);
});

test('level-up messages retain a randomly selected template and newly gained title', async () => {
  const user = await auth.register('signal_level', 'password-two');
  assert.equal(activity.recordLevelUp(user.id, 5, 'Box Hunter', 'Cartridge Keeper'), true);
  const entry = activity.list().find(item => item.type === 'level_up');
  assert.equal(entry.level, 5); assert.equal(entry.title, 'Box Hunter'); assert.equal(entry.titleGained, true);
  assert.match(entry.template, /\{name\}.*\{level\}|\{level\}.*\{name\}/);
});

test('feed user previews include the account\'s current level and title', async () => {
  const user = await auth.register('signal_profile', 'password-profile');
  await auth.updateAccount(user.id, { currentPassword: 'password-profile', publicProfile: true });
  data.db.prepare('INSERT INTO user_progression(user_id, xp) VALUES (?, ?)').run(user.id, 15000);
  activity.recordJoin(user.id);
  const entry = activity.list().find(item => item.username === 'signal_profile');
  assert.equal(entry.userLevel, 5);
  assert.equal(entry.userTitle, 'Cartridge Keeper');
  assert.equal(entry.publicProfile, true);
  auth.setAccountLocked(user.id, true);
  assert.equal(activity.list().find(item => item.username === 'signal_profile').publicProfile, false);
});

test('existing progression history backfills real level crossings with their original timestamp', async () => {
  const user = await auth.register('signal_history', 'password-four');
  const timestamp = new Date(Date.now() - 86400000).toISOString().slice(0, 19).replace('T', ' ');
  data.db.prepare(`INSERT INTO progression_events(user_id,event,ref,amount,created_at)
    VALUES (?, 'game_added', 'historic-level', 1000, ?)`).run(user.id, timestamp);
  assert.equal(activity.backfillLevelUps(), 1);
  assert.equal(activity.backfillLevelUps(), 0);
  const entry = activity.list().find(item => item.username === 'signal_history' && item.type === 'level_up');
  assert.equal(entry.level, 1);
  assert.equal(entry.createdAt, timestamp);
});

test('public Kat·a·log contributions can be safely backfilled into Signal with PEGI and platform identity', async () => {
  const user = await auth.register('signal_curator', 'password-three');
  const game = data.createGame(user.id, { title: 'Signal Public Game', platform: 'PC', pegi: 12 });
  data.db.prepare(`INSERT INTO catalogue_entries(slug,title,title_key,platform,platform_key,pegi,cover_url,status,submitted_by_user_id,source_game_id,published_at)
    VALUES ('signal-public-game-pc','Signal Public Game','signal public game','PC','pc',12,'/covers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg','public',?,?,CURRENT_TIMESTAMP)`).run(user.id, game.id);
  assert.equal(activity.backfillContributions(), 1);
  assert.equal(activity.backfillContributions(), 0);
  const contribution = activity.list().find(entry => entry.type === 'catalogue_contribution');
  assert.equal(contribution?.gameTitle, 'Signal Public Game');
  assert.equal(contribution?.gamePegi, 12);
  assert.equal(contribution?.gamePlatform, 'PC');
});

test('public ratings appear once per release and refresh in place as the rating changes', async () => {
  const { createProgressionBridge } = require('../server/runtime/progression');
  const user = await auth.register('signal_ratings', 'password-ratings');
  const game = data.createGame(user.id, { title: 'Signal Rated Game', platform: 'PC' });
  const result = data.db.prepare(`INSERT INTO catalogue_entries(slug,title,title_key,platform,platform_key,cover_url,status)
    VALUES ('signal-rated-game-pc','Signal Rated Game','signal rated game','PC','pc','/covers/rating-test.jpg','public')`).run();
  const catalogueId = Number(result.lastInsertRowid);
  data.db.prepare('INSERT INTO catalogue_game_links(catalogue_id,game_id,user_id) VALUES (?,?,?)').run(catalogueId, game.id, user.id);
  let refreshes = 0;
  const bridge = createProgressionBridge({
    activity, progression: { recordGame: () => ({ awards: [] }) },
    katalog: { syncGameSafely: () => null }, events: { publishPublicActivity: () => { refreshes++; } },
  });
  const ratings = () => activity.feed().entries.filter(entry => entry.type === 'game_rating' && entry.username === user.username);
  let previous = game;
  function rate(rating, extra = {}) {
    const updated = data.updateGame(user.id, game.id, { ...previous, ...extra, rating });
    bridge.syncKatalogAndRecordProgress(user.id, updated, { previous });
    previous = updated;
  }
  rate(4.5);
  assert.equal(refreshes, 1);
  assert.equal(ratings().length, 1);
  assert.equal(ratings()[0].gameRating, 4.5);
  assert.equal(ratings()[0].gameSlug, 'signal-rated-game-pc');
  const first = ratings()[0];
  rate(4.5, { notes: 'edited notes' });
  assert.equal(refreshes, 1);
  rate(3);
  assert.equal(refreshes, 2);
  assert.deepEqual(ratings().map(({ id, createdAt, gameRating }) => [id, createdAt, gameRating]), [[first.id, first.createdAt, 3]]);
  rate(null);
  assert.equal(ratings().length, 0);
  rate(5);
  assert.equal(ratings()[0].id, first.id);
  rate(5, { playStatus: 'hidden' });
  assert.equal(ratings().length, 0);
  rate(5, { playStatus: 'backlog' });
  assert.equal(ratings()[0].id, first.id);
  const unlistedGame = data.createGame(user.id, { title: 'Unlisted rated game', platform: 'PC', rating: 1, notes: 'Personal notes' });
  bridge.syncKatalogAndRecordProgress(user.id, unlistedGame, { created: true });
  assert.equal(ratings().length, 2);
  const unlisted = ratings().find(entry => entry.gameTitle === unlistedGame.title);
  assert.equal(unlisted.gameRating, 1);
  assert.equal(unlisted.gameSlug, '');
  assert.equal(unlisted.coverUrl, '');
  assert.equal(unlisted.notes, undefined);
  const hidden = data.updateGame(user.id, unlistedGame.id, { ...unlistedGame, playStatus: 'hidden' });
  bridge.syncKatalogAndRecordProgress(user.id, hidden, { previous: unlistedGame });
  assert.equal(ratings().length, 1);
  const visible = data.updateGame(user.id, unlistedGame.id, { ...hidden, playStatus: 'backlog' });
  bridge.syncKatalogAndRecordProgress(user.id, visible, { previous: hidden });
  assert.equal(ratings().find(entry => entry.gameTitle === unlistedGame.title).id, unlisted.id);
  data.deleteGame(user.id, unlistedGame.id);
  assert.equal(ratings().length, 1);
  await auth.updateAccount(user.id, { currentPassword: 'password-ratings', hideFromActivity: true });
  assert.equal(ratings().length, 0);
});

test('Signal records real visible play status transitions in order', async () => {
  const { createProgressionBridge } = require('../server/runtime/progression');
  const user = await auth.register('signal_status', 'password-status');
  const game = data.createGame(user.id, { title: 'Signal Status Game', platform: 'PC', notes: 'Private notes' });
  let refreshes = 0;
  const bridge = createProgressionBridge({
    activity, progression: { recordGame: () => ({ awards: [] }) },
    katalog: { syncGameSafely: () => null }, events: { publishPublicActivity: () => { refreshes++; } },
  });
  const statuses = () => activity.feed().entries.filter(entry => entry.type === 'game_status' && entry.username === user.username);
  function setStatus(playStatus, extra = {}) {
    const current = data.getGame(user.id, game.id);
    const updated = data.updateGame(user.id, game.id, { ...current, ...extra, playStatus }, { includePrevious: true });
    bridge.syncKatalogAndRecordProgress(user.id, updated.game, { previous: updated.previous });
  }
  bridge.syncKatalogAndRecordProgress(user.id, game, { created: true });
  assert.equal(statuses().length, 0);
  setStatus('playing', { rating: 4 });
  assert.equal(refreshes, 1);
  setStatus('playing', { notes: 'New private notes' });
  assert.equal(refreshes, 1);
  for (const status of ['paused', 'playing', 'completed', 'abandoned', 'backlog']) setStatus(status);
  assert.deepEqual(statuses().map(entry => entry.playStatus), ['backlog', 'abandoned', 'completed', 'playing', 'paused', 'playing']);
  for (const entry of statuses()) {
    assert.equal(entry.gameTitle, 'Signal Status Game');
    assert.equal(entry.gamePlatform, 'PC');
    assert.equal(entry.notes, undefined);
  }
  setStatus('hidden');
  assert.equal(statuses().length, 0);
  setStatus('backlog');
  assert.equal(statuses().length, 6);
  await auth.updateAccount(user.id, { currentPassword: 'password-status', hideFromActivity: true });
  assert.equal(statuses().length, 0);
  await auth.updateAccount(user.id, { currentPassword: 'password-status', hideFromActivity: false });
  data.deleteGame(user.id, game.id);
  assert.equal(statuses().length, 0);
});

test('rating history restores visible games at their original timestamps once', async () => {
  const user = await auth.register('rating_history', 'password-history');
  const timestamp = new Date(Date.now() - 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const visible = data.createGame(user.id, { title: 'Old visible rating', platform: 'PC', rating: 3.5 });
  const hidden = data.createGame(user.id, { title: 'Old hidden rating', platform: 'PC', rating: 3, playStatus: 'hidden' });
  const insert = data.db.prepare(`INSERT INTO progression_events(user_id,event,ref,amount,created_at)
    VALUES (?, 'rating_added', ?, 10, ?)`);
  for (const game of [visible, hidden]) insert.run(user.id, String(game.id), timestamp);
  assert.equal(activity.backfillGameRatings(), 1);
  assert.equal(activity.backfillGameRatings(), 0);
  const rows = activity.list().filter(row => row.type === 'game_rating' && row.username === user.username);
  assert.deepEqual(rows.map(row => [row.gameTitle, row.gameRating, row.createdAt]), [[visible.title, 3.5, timestamp]]);
});

test('Signal restores evidenced recent starts and completions at their original timestamps', async () => {
  const user = await auth.register('status_history', 'password-status-history');
  const played = data.createGame(user.id, { title: 'Archived start', platform: 'PC', playStatus: 'abandoned' });
  const finished = data.createGame(user.id, { title: 'Archived finish', platform: 'PC', playStatus: 'completed' });
  const hidden = data.createGame(user.id, { title: 'Hidden finish', platform: 'PC', playStatus: 'hidden' });
  const startedAt = new Date(Date.now() - 172800000).toISOString().slice(0, 19).replace('T', ' ');
  const completedAt = new Date(Date.now() - 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const insert = data.db.prepare('INSERT INTO progression_events(user_id,event,ref,amount,created_at) VALUES (?,?,?,10,?)');
  insert.run(user.id, 'playing_started', String(played.id), startedAt);
  insert.run(user.id, 'game_completed', String(finished.id), completedAt);
  insert.run(user.id, 'game_completed', String(hidden.id), completedAt);
  assert.equal(activity.backfillGameStatuses(), 2);
  assert.equal(activity.backfillGameStatuses(), 0);
  const rows = activity.list().filter(row => row.type === 'game_status' && row.username === user.username);
  assert.deepEqual(rows.map(row => [row.gameTitle, row.playStatus, row.createdAt]), [
    [finished.title, 'completed', completedAt],
    [played.title, 'playing', startedAt],
  ]);
});

test('admin announcements stay drafts until published and a pinned notice leads Signal', () => {
  const draft = activity.createAnnouncement({ title: 'Night shift', body: 'Fresh metadata is **live**.' });
  assert.equal(draft.draft, true);
  assert.equal(activity.feed().entries.some(entry => entry.id === draft.id && entry.type === 'announcement'), false);
  const published = activity.publishAnnouncement(draft.id);
  assert.equal(published.draft, false);
  assert.equal(activity.feed().entries.some(entry => entry.id === draft.id && entry.type === 'announcement'), true);
  const pinned = activity.pinAnnouncement(draft.id);
  assert.equal(pinned.pinned, true);
  const feed = activity.feed();
  assert.equal(feed.pinned.id, draft.id);
  assert.equal(feed.entries.some(entry => entry.id === draft.id && entry.type === 'announcement'), false);
  assert.equal(activity.unpinAnnouncement(draft.id).pinned, false);
  assert.equal(activity.unpublishAnnouncement(draft.id).draft, true);
});


test('the latest published announcement stays featured beyond the normal feed window', () => {
  data.db.prepare('DELETE FROM announcements').run();
  const old = activity.createAnnouncement({ title: 'Older release', body: 'Still current.' });
  activity.publishAnnouncement(old.id);
  data.db.prepare("UPDATE announcements SET published_at=datetime('now','-45 days') WHERE id=?").run(old.id);
  activity.createAnnouncement({ title: 'Unpublished replacement', body: 'Not ready.' });
  let entries = activity.feed().entries.filter(entry => entry.type === 'announcement');
  assert.deepEqual(entries.map(entry => [entry.id, entry.featured]), [[old.id, true]]);
  activity.updateAnnouncement(old.id, { title: 'Edited older release', body: 'Still current.' });
  entries = activity.feed().entries.filter(entry => entry.type === 'announcement');
  assert.equal(entries[0].featured, true);
  assert.equal(entries[0].title, 'Edited older release');
});

test('publishing replaces the feature immediately while older news stays in Updates', () => {
  data.db.prepare('DELETE FROM announcements').run();
  const old = activity.createAnnouncement({ title: 'Previous release', body: 'Previous.' });
  activity.publishAnnouncement(old.id);
  data.db.prepare("UPDATE announcements SET published_at=datetime('now','-1 day') WHERE id=?").run(old.id);
  const latest = activity.createAnnouncement({ title: 'New release', body: 'New.' });
  activity.publishAnnouncement(latest.id);
  let feed = activity.feed();
  assert.deepEqual(feed.entries.filter(entry => entry.type === 'announcement').map(entry => [entry.id, entry.featured]), [[latest.id, true], [old.id, false]]);
  activity.pinAnnouncement(latest.id);
  feed = activity.feed();
  assert.equal(feed.pinned.id, latest.id);
  assert.deepEqual(feed.entries.filter(entry => entry.type === 'announcement').map(entry => [entry.id, entry.featured]), [[old.id, true]]);
  activity.unpinAnnouncement(latest.id);
  assert.equal(activity.feed().entries.find(entry => entry.featured).id, latest.id);
  activity.unpublishAnnouncement(latest.id);
  assert.equal(activity.feed().entries.find(entry => entry.featured).id, old.id);
  activity.deleteAnnouncement(old.id);
  assert.equal(activity.feed().entries.some(entry => entry.featured), false);
});

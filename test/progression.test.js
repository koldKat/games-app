const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dbPath = path.join('/tmp', `games-progression-test-${process.pid}.db`);
process.env.DB_PATH = dbPath;
const data = require('../server/db');
const auth = require('../server/auth');
const { computeLevel, progressForXp, xpForLevel, titleForLevel, levelCapForUserCount } = require('../server/progression-policy');
const { createProgressionService } = require('../server/progression-service');

test.after(() => { data.db.close(); for (const suffix of ['', '-shm', '-wal']) fs.rmSync(`${dbPath}${suffix}`, { force: true }); });

test('uses the Gamebooks triangular level curve and collector titles', () => {
  assert.equal(xpForLevel(1), 1000); assert.equal(xpForLevel(2), 3000); assert.equal(xpForLevel(10), 55000);
  assert.equal(computeLevel(2999), 1); assert.equal(computeLevel(3000), 2);
  assert.equal(progressForXp(55000).level, 10); assert.equal(titleForLevel(60), 'Canon Keeper');
});

test('level cap is at least 100 and scales with registered accounts without truncating XP', () => {
  assert.equal(levelCapForUserCount(99), 100);
  assert.equal(levelCapForUserCount(100), 100);
  assert.equal(levelCapForUserCount(101), 101);
  const xp = xpForLevel(110);
  const capped = progressForXp(xp, 101);
  assert.equal(capped.xp, xp);
  assert.equal(capped.level, 101);
  assert.equal(capped.levelCap, 101);
  assert.equal(capped.nextLevelXp, capped.currentLevelXp);
  const expanded = progressForXp(xp, 125);
  assert.equal(expanded.level, 110);
  assert.equal(expanded.nextLevelXp, xpForLevel(111));
});

test('awards each account event/ref combination only once', async () => {
  const user = await auth.register('xp_idempotent', 'password-one');
  const first = data.progression.award(user.id, 'favourite_added', 'game:1');
  const repeat = data.progression.award(user.id, 'favourite_added', 'game:1');
  assert.equal(first.awarded, true); assert.equal(repeat.awarded, false); assert.equal(data.progression.info(user.id).xp, 10);
});

test('backfill credits existing enriched games once and remains safe to rerun', async () => {
  const user = await auth.register('xp_backfill', 'password-two');
  const game = data.createGame(user.id, { title: 'Test Shelf', platform: 'PC', ownership: 'wanted', favorite: true, rating: 4,
    publisher: 'Studio', releaseYear: 2020, description: 'A properly recorded game.', coverUrl: '/covers/0123456789abcdef0123456789abcdef.jpg',
    pegi: 12, pegiUrl: 'https://pegi.info/test', hltbId: 7, hltbTitle: 'Test Shelf', hltbMainStory: 5 });
  const service = createProgressionService({ store: data.progression, data });
  const first = service.backfill(user.id); const second = service.backfill(user.id);
  assert.ok(first.awards.length > 0); assert.equal(second.awards.length, 0); assert.ok(first.progress.xp >= 50); assert.equal(game.title, 'Test Shelf');
});

test('notes and fulfilled wishlists award their one-time events', async () => {
  const user = await auth.register('xp_notes', 'password-four');
  const game = data.createGame(user.id, { title: 'Notes Game', platform: 'PC', ownership: 'wanted' });
  const service = createProgressionService({ store: data.progression, data });
  const updated = { ...game, ownership: 'owned', notes: 'Steelbook edition.' };
  const events = service.recordGame(user.id, updated, { previous: game }).awards.map(item => item.event);
  assert.ok(events.includes('note_added')); assert.ok(events.includes('wishlist_fulfilled'));
  assert.equal(service.recordGame(user.id, updated, { previous: game }).awards.some(item => ['note_added', 'wishlist_fulfilled'].includes(item.event)), false);
});

test('a thread author receives one engagement award when another account replies', async () => {
  const user = await auth.register('xp_forum_host', 'password-seven');
  const service = createProgressionService({ store: data.progression, data });
  const first = service.recordForumReplyReceived(user.id, 71);
  const repeat = service.recordForumReplyReceived(user.id, 71);
  assert.deepEqual(first.awards.map(item => item.event), ['forum_reply_received']);
  assert.equal(repeat.awards.length, 0);
});

test('public Kat·a·log contributions award once and safely backfill', async () => {
  const user = await auth.register('xp_contributor', 'password-five');
  const game = data.createGame(user.id, { title: 'Public Record', platform: 'PC' });
  const service = createProgressionService({ store: data.progression, data });
  assert.deepEqual(service.recordGame(user.id, game, { katalogContribution: true }).awards.filter(item => item.event === 'catalogue_contribution').map(item => item.amount), [30]);
  assert.equal(service.recordGame(user.id, game, { katalogContribution: true }).awards.some(item => item.event === 'catalogue_contribution'), false);
  const next = data.createGame(user.id, { title: 'Another Public Record', platform: 'PC' });
  const backfill = service.backfillKatalogContributions([{ userId: user.id, gameId: game.id }, { userId: user.id, gameId: next.id }]);
  assert.deepEqual(backfill.awards.map(item => item.event), ['catalogue_contribution']);
});

test('awards report each crossed collector level for Signal to record', async () => {
  const user = await auth.register('xp_signal_level', 'password-six');
  const game = data.createGame(user.id, { title: 'Signal Level', platform: 'PC' });
  data.progression.setConfig({ game_added: 1000 });
  const service = createProgressionService({ store: data.progression, data });
  const award = service.recordGame(user.id, game, { created: true }).awards.find(item => item.event === 'game_added');
  assert.deepEqual(award.levels, [{ level: 1, title: 'Shelf Scout', previousTitle: 'Uncatalogued' }]);
  data.progression.setConfig({ game_added: 50 });
});

test('Steam imports record per-game XP with one final collection milestone scan', async () => {
  const user = await auth.register('xp_steam_batch', 'password-eight');
  const games = ['One', 'Two', 'Three'].map(title => data.createGame(user.id, { title, platform: 'Steam', ownership: 'owned', mediaFormat: 'digital' }));
  const service = createProgressionService({ store: data.progression, data });
  const first = service.recordImportedGames(user.id, games);
  assert.equal(first.awards.filter(item => item.event === 'game_added').length, 3);
  assert.equal(first.awards.filter(item => item.event === 'platform_first').length, 1);
  assert.equal(service.recordImportedGames(user.id, games).awards.length, 0);
});

test('collection achievements award multiple platforms, mixed formats, and platform depth once', async () => {
  const user = await auth.register('xp_collection_achievements', 'password-nine');
  const service = createProgressionService({ store: data.progression, data });
  const physical = data.createGame(user.id, { title: 'Double Shelf', platform: 'PC', ownership: 'owned', mediaFormat: 'physical' });
  const digital = data.createGame(user.id, { title: 'Double Shelf Digital', platform: 'PC', ownership: 'owned', mediaFormat: 'digital' });
  const secondPlatform = data.createGame(user.id, { title: 'Double Shelf Switch', platform: 'Nintendo Switch', ownership: 'owned', mediaFormat: 'physical' });
  const canonical = data.canonical.upsertGame({ title: 'Double Shelf' }, { allowLocal: true });
  data.db.prepare('UPDATE games SET canonical_game_id=? WHERE id IN (?,?,?)').run(canonical.id, physical.id, digital.id, secondPlatform.id);
  for (let index = 1; index <= 24; index++) data.createGame(user.id, {
    title: `PC Specialist ${index}`, platform: 'PC', ownership: 'owned', mediaFormat: 'digital',
  });

  const first = service.backfillCollectionAchievements(user.id);
  const second = service.backfillCollectionAchievements(user.id);
  const achievementAwards = first.awards.filter(item => ['multiplatform_collector', 'format_double_dip', 'platform_specialist'].includes(item.event));
  assert.deepEqual(achievementAwards.map(item => item.event).sort(), ['format_double_dip', 'multiplatform_collector', 'platform_specialist']);
  assert.equal(achievementAwards.reduce((sum, item) => sum + item.amount, 0), 220);
  assert.equal(second.awards.length, 0);
  assert.equal(data.progression.config().filter(item => ['multiplatform_collector', 'format_double_dip', 'platform_specialist'].includes(item.event)).length, 3);
});

test('hidden and wishlisted records do not qualify for collection achievements', async () => {
  const user = await auth.register('xp_collection_exclusions', 'password-ten');
  const service = createProgressionService({ store: data.progression, data });
  data.createGame(user.id, { title: 'Not Owned', platform: 'PC', ownership: 'wanted', mediaFormat: 'physical' });
  data.createGame(user.id, { title: 'Not Owned', platform: 'Nintendo Switch', ownership: 'wanted', mediaFormat: 'digital' });
  data.createGame(user.id, { title: 'Hidden Pair', platform: 'PC', ownership: 'owned', mediaFormat: 'physical', playStatus: 'hidden' });
  data.createGame(user.id, { title: 'Hidden Pair Digital', platform: 'PC', ownership: 'owned', mediaFormat: 'digital', playStatus: 'hidden' });
  const hidden = data.db.prepare("SELECT id FROM games WHERE user_id=? AND title LIKE 'Hidden Pair%'").all(user.id).map(row => row.id);
  const canonical = data.canonical.upsertGame({ title: 'Hidden Pair' }, { allowLocal: true });
  data.db.prepare(`UPDATE games SET canonical_game_id=? WHERE id IN (${hidden.map(() => '?').join(',')})`).run(canonical.id, ...hidden);
  const result = service.backfillCollectionAchievements(user.id);
  assert.equal(result.awards.some(item => ['multiplatform_collector', 'format_double_dip', 'platform_specialist'].includes(item.event)), false);
});

test('one owned record with both format flags earns the double-dip award', async () => {
  const user = await auth.register('xp_single_record_double_dip', 'password-eleven');
  const game = data.createGame(user.id, { title: 'One Row Double Dip', platform: 'PlayStation 5', ownership: 'owned', mediaFormats: ['physical', 'digital'] });
  const service = createProgressionService({ store: data.progression, data });
  const result = service.recordGame(user.id, game, { created: true });
  assert.deepEqual(result.awards.filter(item => item.event === 'format_double_dip').map(item => item.amount), [30]);
  assert.equal(service.recordGame(user.id, game).awards.some(item => item.event === 'format_double_dip'), false);
});

test('Crew members earn personal XP without inheriting library achievements or metadata', async () => {
  const owner = await auth.register('xp_crew_owner', 'password-twelve');
  const member = await auth.register('xp_crew_member', 'password-thirteen');
  const games = Array.from({ length: 25 }, (_, index) => data.createGame(owner.id, {
    title: `Crew Game ${index}`, platform: 'PC', ownership: 'owned', description: 'Already filled in.',
  }));
  const invite = data.crews.invite(owner.id, 'xp_crew_member');
  data.crews.accept(member.id, invite.id);
  const service = createProgressionService({ store: data.progression, data });

  const initial = data.getGame(member.id, games[0].id);
  const playing = data.updateGame(member.id, initial.id, { ...initial, rating: 4, playStatus: 'playing' });
  assert.deepEqual(service.recordGame(member.id, playing, { previous: initial }).awards.map(award => award.event),
    ['rating_added', 'playing_started']);
  const contributed = data.updateGame(member.id, initial.id, { ...playing, publisher: 'Newly recorded publisher' });
  assert.deepEqual(service.recordGame(member.id, contributed, { previous: playing }).awards.map(award => award.event),
    ['publisher_added']);
  for (const game of games.slice(0, 9)) data.updateGame(member.id, game.id, { ...data.getGame(member.id, game.id), playStatus: 'completed' });
  const beforeCompletion = data.getGame(member.id, games[9].id);
  const last = data.updateGame(member.id, games[9].id, { ...beforeCompletion, playStatus: 'completed' });
  assert.deepEqual(service.recordGame(member.id, last, { previous: beforeCompletion }).awards.map(award => award.event),
    ['game_completed', 'completed_count_10']);

  const personalGame = data.createGame(member.id, { title: 'Member Game', platform: 'PC', ownership: 'owned' });
  assert.deepEqual(service.recordGame(member.id, personalGame, { created: true }).awards.map(award => award.event),
    ['game_added', 'platform_first']);
  assert.equal(data.progression.info(member.id).xp, 420);
  const ownerAwards = service.recordGame(owner.id, games[0]).awards.map(award => award.event);
  assert.ok(ownerAwards.includes('game_count_25'));
  assert.ok(ownerAwards.includes('platform_specialist'));
});

test('Crew XP caps each peer at half the award and divides it equally among larger crews', async () => {
  const actor = await auth.register('crew_xp_actor', 'crew-test-password');
  const first = await auth.register('crew_xp_first', 'crew-test-password');
  const second = await auth.register('crew_xp_second', 'crew-test-password');
  const join = (member, crew) => data.crews.accept(member.id, data.crews.invite(actor.id, member.username, crew).id);
  const crew = data.crews.create(actor.id, 'Crew XP test').crewId;
  join(first, crew);
  join(second, crew);
  const store = data.progression;
  store.setConfig({ note_added: 1000, forum_reply: 5 });
  try {
    const earned = store.award(actor.id, 'note_added', 'shared-action');
    assert.equal(earned.progress.xp, 1000);
    assert.deepEqual(earned.crewShares.map(item => [item.userId, item.amount]), [[first.id, 500], [second.id, 500]]);
    assert.deepEqual(store.award(actor.id, 'note_added', 'shared-action').crewShares, []);
    const joinAward = store.award(first.id, 'crew_joined', String(crew));
    assert.deepEqual(joinAward.crewShares, []);
    const odd = store.award(actor.id, 'forum_reply', 'odd-1');
    assert.deepEqual(odd.crewShares.map(item => item.amount), [2.5, 2.5]);
    assert.equal(store.info(first.id).xp, 602.5);
    assert.equal(store.info(second.id).xp, 502.5);
    assert.equal(store.info(first.id).recent[0].amount, 2.5);
    store.award(actor.id, 'forum_reply', 'odd-2');
    assert.equal(store.info(first.id).xp, 605);
    assert.equal(store.info(second.id).xp, 505);
    assert.equal(store.info(actor.id).xp, 1010);
    assert.equal(store.info(second.id).recent[0].label, 'Crew XP');
    data.crews.leave(second.id, crew);
    const afterLeave = store.award(actor.id, 'forum_reply', 'member-left');
    assert.deepEqual(afterLeave.crewShares.map(item => [item.userId, item.amount]), [[first.id, 2.5]]);
    assert.equal(afterLeave.progress.xp, 1015);
    assert.equal(store.info(first.id).xp, 607.5);
    assert.equal(store.info(first.id).recent[0].amount, 2.5);
    assert.equal(store.info(second.id).xp, 505);
    join(second, crew);
    const third = await auth.register('crew_xp_third', 'crew-test-password');
    join(third, crew);
    store.setConfig({ forum_reply: 1 });
    const fractional = store.award(actor.id, 'forum_reply', 'third-1');
    assert.deepEqual(fractional.crewShares.map(item => item.amount), Array(3).fill(1 / 3));
    store.award(actor.id, 'forum_reply', 'third-2');
    store.award(actor.id, 'forum_reply', 'third-3');
    assert.ok(Math.abs(store.info(first.id).xp - 608.5) < 1e-9);
    assert.equal(store.info(second.id).xp, 506);
    assert.equal(store.info(third.id).xp, 1);

    const fourth = await auth.register('crew_xp_fourth', 'crew-test-password');
    join(fourth, crew);
    const quarter = store.award(first.id, 'note_added', 'five-members');
    assert.equal(quarter.progress.xp, store.info(first.id).xp);
    assert.ok(Math.abs(quarter.progress.xp - 1608.5) < 1e-9);
    assert.deepEqual(quarter.crewShares.map(item => [item.userId, item.amount]),
      [[actor.id, 250], [second.id, 250], [third.id, 250], [fourth.id, 250]]);
  } finally {
    store.setConfig({ note_added: 5, forum_reply: 5 });
  }
});

test('Crew XP backfill uses recorded member join times and is idempotent', async () => {
  const owner = await auth.register('crew_history_owner', 'crew-test-password');
  const early = await auth.register('crew_history_early', 'crew-test-password');
  const late = await auth.register('crew_history_late', 'crew-test-password');
  const crew = data.crews.create(owner.id, 'Historical crew').crewId;
  for (const member of [early, late]) data.crews.accept(member.id, data.crews.invite(owner.id, member.username, crew).id);
  const join = data.db.prepare('UPDATE crew_members SET joined_at=? WHERE user_id=? AND crew_id=?');
  join.run('2026-11-21 12:00:01', owner.id, crew);
  join.run('2026-11-21 12:00:02', early.id, crew);
  join.run('2026-11-21 12:00:04', late.id, crew);
  const changeTime = data.db.prepare('UPDATE progression_events SET created_at=? WHERE user_id=? AND ref=?');
  const store = data.progression;
  for (const [ref, second] of [['before-peer', '01'], ['one-peer', '03'], ['two-peers', '05']]) {
    store.award(owner.id, 'rating_added', ref, { share: false });
    changeTime.run('2026-11-21 12:00:' + second, owner.id, ref);
  }
  const backfilled = store.backfillCrewXp();
  assert.equal(backfilled.find(row => row.userId === early.id).progress.xp, 10);
  assert.equal(backfilled.find(row => row.userId === late.id).progress.xp, 5);
  assert.equal(store.info(owner.id).xp, 30);
  assert.deepEqual(store.backfillCrewXp(), []);
  assert.equal(store.info(early.id).xp, 10);
  assert.equal(store.info(late.id).xp, 5);
});

test('each play status awards XP once per game for the account that changes it', async () => {
  const user = await auth.register('xp_play_status', 'play-status-password');
  const game = data.createGame(user.id, { title: 'Stateful game', platform: 'PC' });
  const service = createProgressionService({ store: data.progression, data });
  const expected = new Map([
    ['playing_started', 10], ['game_paused', 10], ['game_abandoned', 10], ['backlog_returned', 10], ['game_completed', 75],
  ]);
  const statusAwards = (current, options) => service.recordGame(user.id, current, options)
    .awards.filter(award => expected.has(award.event)).map(({ event, amount }) => [event, amount]);

  assert.deepEqual(statusAwards(game, { created: true }), []);
  assert.deepEqual(statusAwards({ ...game, playStatus: 'playing' }, { previous: { ...game, playStatus: 'hidden' } }), []);
  assert.deepEqual(statusAwards({ ...game, playStatus: 'hidden' }, { previous: game }), []);

  let previous = game;
  for (const [index, playStatus] of ['playing', 'paused', 'abandoned', 'backlog', 'completed'].entries()) {
    const current = { ...game, playStatus };
    assert.deepEqual(statusAwards(current, { previous }), [[...expected][index]]);
    assert.deepEqual(statusAwards(current, { previous: current }), []);
    previous = current;
  }
  assert.deepEqual(statusAwards({ ...game, playStatus: 'playing' }, { previous }), []);
  const second = data.createGame(user.id, { title: 'Second stateful game', platform: 'PC' });
  assert.deepEqual(statusAwards({ ...second, playStatus: 'playing' }, { previous: second }), [['playing_started', 10]]);
});

test('status XP backfill credits confirmed historical transitions and eligible crew once', async () => {
  require('../server/activity');
  const owner = await auth.register('xp_status_history', 'play-status-password');
  const early = await auth.register('xp_status_crew_early', 'play-status-password');
  const late = await auth.register('xp_status_crew_late', 'play-status-password');
  const crew = data.crews.create(owner.id, 'Status History Crew').crewId;
  for (const member of [early, late]) data.crews.accept(member.id, data.crews.invite(owner.id, member.username, crew).id);
  const setJoinTime = data.db.prepare('UPDATE crew_members SET joined_at=? WHERE user_id=?');
  setJoinTime.run('2026-11-01 10:00:00', owner.id);
  setJoinTime.run('2026-11-01 10:00:00', early.id);
  setJoinTime.run('2026-11-03 10:00:00', late.id);
  const game = data.createGame(owner.id, { title: 'Recorded status', platform: 'PC' });
  data.createGame(owner.id, { title: 'Unrecorded status', platform: 'PC', playStatus: 'abandoned' });
  const store = data.progression;
  store.enableCrewSharing();
  store.award(owner.id, 'playing_started', game.id, { share: false });
  const insertActivity = data.db.prepare(`INSERT INTO activity_events(type,user_id,event_ref,data_json,created_at)
    VALUES ('game_status',?,?,?,?)`);
  function record(status, day) {
    insertActivity.run(owner.id, `game:${game.id}:${day}`, JSON.stringify({ playStatus: status }), `2026-11-0${day} 12:00:00`);
  }
  record('playing', 1);
  record('paused', 2);
  record('paused', 4);

  const results = store.backfillPlayStatusXp();
  assert.deepEqual(results.map(({ userId, awards }) => [userId, awards.map(({ event, amount }) => [event, amount])]), [
    [owner.id, [['game_paused', 10]]], [early.id, [['crew_shared_xp', 5]]],
  ]);
  assert.equal(store.info(owner.id).xp, 20);
  assert.equal(store.info(early.id).xp, 5);
  assert.equal(store.info(late.id).xp, 0);
  assert.equal(store.info(owner.id).recent[0].createdAt, '2026-11-02 12:00:00');
  assert.deepEqual(store.backfillPlayStatusXp(), []);
});

'use strict';

const { hasPegiMetadata, hasHltbMetadata, hasDurableCover, normalizeKatalogText } = require('./katalog-policy');
const { PLAY_STATUS_XP_EVENTS } = require('./progression-policy');
const { CREW_SHARES } = require('./crew-xp');
const { mediaFormatsForGame } = require('./media-format-policy');

const GAME_MILESTONES = [10, 25, 50, 100, 250, 500, 1000];
const ENRICHED_MILESTONES = [10, 25, 50];
const COMPLETED_MILESTONES = [10, 25, 50];
const COLLECTION_ACHIEVEMENTS_BACKFILL = 'collection-achievements-v1';
const PLATFORM_SPECIALIST_COUNT = 25;
const platformKey = value => String(value || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
const titleKey = normalizeKatalogText;
const isPersonalGame = (userId, game) => game.ownerUserId == null || Number(game.ownerUserId) === Number(userId);
const SHARED_METADATA_AWARDS = [
  ['cover_added', hasDurableCover],
  ['pegi_added', hasPegiMetadata],
  ['hltb_added', hasHltbMetadata],
  ['description_added', game => String(game.description || '').trim()],
  ['note_added', game => String(game.notes || '').trim()],
  ['publisher_added', game => String(game.publisher || '').trim()],
  ['release_year_added', game => Number(game.releaseYear)],
];
const gameKey = game => Number(game.canonicalGameId) > 0 ? `canonical-${Number(game.canonicalGameId)}` : `title-${titleKey(game.title)}`;
function isEnriched(game) { return hasDurableCover(game) && hasPegiMetadata(game) && hasHltbMetadata(game) && Boolean(String(game.description || '').trim()); }

function createProgressionService({ store, data }) {
  function award(userId, event, ref, awarded, options) {
    const result = store.award(userId, event, ref, options);
    if (result.awarded) {
      const entry = { event, ref, amount: result.amount, levels: result.levels };
      if (result.crewShares?.length) Object.defineProperty(entry, CREW_SHARES, { value: result.crewShares });
      awarded.push(entry);
    }
    return result;
  }
  function awardCollectionMilestones(userId, give) {
    const games = data.listLibraryMilestoneGames
      ? data.listLibraryMilestoneGames(userId)
      : data.listGames(userId, {}).filter(game => isPersonalGame(userId, game));
    const enriched = games.filter(isEnriched).length;
    for (const count of GAME_MILESTONES) if (games.length >= count) give(`game_count_${count}`, count);
    for (const count of ENRICHED_MILESTONES) if (enriched >= count) give(`enriched_count_${count}`, count);
    awardCompletedMilestones(userId, give, games);
    awardCollectionAchievements(games, give);
  }
  function awardCompletedMilestones(userId, give, games) {
    const completed = data.countCompletedCrewGames
      ? data.countCompletedCrewGames(userId)
      : (games ?? data.listGames(userId, {})).filter(game => game.playStatus === 'completed').length;
    for (const count of COMPLETED_MILESTONES) if (completed >= count) give(`completed_count_${count}`, count);
  }
  function awardCollectionAchievements(games, give) {
    const owned = games.filter(game => game.ownership === 'owned' && game.playStatus !== 'hidden');
    const platformsByGame = new Map();
    const formatsByRelease = new Map();
    const gamesByPlatform = new Map();
    for (const game of owned) {
      const identity = gameKey(game); const platform = platformKey(game.platform);
      if (!titleKey(game.title) || !platform) continue;
      if (!platformsByGame.has(identity)) platformsByGame.set(identity, new Set());
      platformsByGame.get(identity).add(platform);
      const release = `${identity}:${platform}`;
      if (!formatsByRelease.has(release)) formatsByRelease.set(release, new Set());
      for (const format of mediaFormatsForGame(game)) formatsByRelease.get(release).add(format);
      if (!gamesByPlatform.has(platform)) gamesByPlatform.set(platform, new Set());
      gamesByPlatform.get(platform).add(identity);
    }
    for (const [identity, platforms] of platformsByGame) if (platforms.size >= 2) give('multiplatform_collector', identity);
    for (const [release, formats] of formatsByRelease) if (formats.has('physical') && formats.has('digital')) give('format_double_dip', release);
    for (const [platform, gamesOnPlatform] of gamesByPlatform) if (gamesOnPlatform.size >= PLATFORM_SPECIALIST_COUNT) give('platform_specialist', platform);
  }
  function collectionGames(userId) {
    return typeof data.listProgressionGames === 'function' ? data.listProgressionGames(userId) : data.listGames(userId, {});
  }
  function backfillCollectionAchievements(userId) {
    if (store.hasMigration?.(userId, COLLECTION_ACHIEVEMENTS_BACKFILL)) return { progress: store.info(userId), awards: [] };
    const awards = []; let latest = { progress: store.info(userId) };
    const give = (event, ref) => { latest = award(userId, event, ref, awards, { share: false }); };
    awardCollectionAchievements(collectionGames(userId), give);
    store.markMigration?.(userId, COLLECTION_ACHIEVEMENTS_BACKFILL);
    return { progress: latest.progress, awards };
  }
  function backfillCollectionAchievementsForAll() {
    const userIds = typeof data.listUserIds === 'function' ? data.listUserIds() : [];
    return userIds.map(userId => ({ userId, ...backfillCollectionAchievements(userId) }));
  }
  function recordGame(userId, game, { created = false, previous = null, katalogContribution = false, share = true } = {}) {
    if (!game?.id) return { progress: store.info(userId), awards: [] };
    const awards = []; let latest = { progress: store.info(userId) };
    const give = (event, ref) => { latest = award(userId, event, ref, awards, { share }); };
    const personalGame = isPersonalGame(userId, game);
    if (created && personalGame) give('game_added', game.id);
    for (const [event, hasMetadata] of SHARED_METADATA_AWARDS) {
      if (hasMetadata(game) && (personalGame || (previous && !hasMetadata(previous)))) give(event, game.id);
    }
    if (Number(game.rating)) give('rating_added', game.id);
    if (Number(game.favorite)) give('favourite_added', game.id);
    if (personalGame && game.ownership === 'wanted') give('wishlisted', game.id);
    if (personalGame && previous?.ownership === 'wanted' && game.ownership === 'owned') give('wishlist_fulfilled', game.id);
    const statusEvent = PLAY_STATUS_XP_EVENTS.get(game.playStatus);
    const changedStatus = previous && previous.playStatus !== 'hidden' && previous.playStatus !== game.playStatus;
    const createdInProgress = created && (game.playStatus === 'playing' || game.playStatus === 'completed');
    if (statusEvent && (changedStatus || createdInProgress)) give(statusEvent, game.id);
    if (katalogContribution) give('catalogue_contribution', game.id);
    if (personalGame) {
      if (platformKey(game.platform)) give('platform_first', platformKey(game.platform));
      awardCollectionMilestones(userId, give);
    } else if (game.playStatus === 'completed') {
      awardCompletedMilestones(userId, give);
    }
    return { progress: latest.progress, awards };
  }
  function recordImportedGames(userId, games = [], { milestones = true } = {}) {
    const awards = []; let latest = { progress: store.info(userId) };
    const give = (event, ref) => { latest = award(userId, event, ref, awards); };
    for (const game of games) {
      if (!game?.id || !isPersonalGame(userId, game)) continue;
      give('game_added', game.id);
      if (platformKey(game.platform)) give('platform_first', platformKey(game.platform));
    }
    if (milestones) awardCollectionMilestones(userId, give);
    return { progress: latest.progress, awards };
  }
  function recordCrewJoin(userId, crewId) {
    const awards = [];
    const result = award(userId, 'crew_joined', `crew:${crewId}`, awards);
    return { progress: result.progress, awards };
  }
  function recordAvatar(userId) { const awards = []; const result = award(userId, 'avatar_added', 'first-avatar', awards); return { progress: result.progress, awards }; }
  function recordForumThread(userId, threadId) { const awards = []; const result = award(userId, 'forum_thread', `thread-${threadId}`, awards); return { progress: result.progress, awards }; }
  function recordForumReply(userId, threadId, postId) { const awards = []; const result = award(userId, 'forum_reply', `post-${postId || threadId}`, awards); return { progress: result.progress, awards }; }
  function recordForumReplyReceived(userId, threadId) { const awards = []; const result = award(userId, 'forum_reply_received', `thread-${threadId}`, awards); return { progress: result.progress, awards }; }
  function backfillKatalogContributions(contributions = []) {
    const awards = [];
    for (const contribution of contributions) award(contribution.userId, 'catalogue_contribution', contribution.gameId, awards, { share: false });
    const progress = contributions.length ? store.info(contributions[contributions.length - 1].userId) : null;
    return { progress, awards };
  }
  function backfill(userId) { if (store.isBackfilled(userId)) return { progress: store.info(userId), awards: [] }; let result = { progress: store.info(userId), awards: [] }; for (const game of data.listGames(userId, {}).filter(game => isPersonalGame(userId, game))) { const next = recordGame(userId, game, { created: true, share: false }); result = { progress: next.progress, awards: [...result.awards, ...next.awards] }; } store.markBackfilled(userId); return result; }
  return { backfill, backfillCollectionAchievements, backfillCollectionAchievementsForAll, backfillKatalogContributions, info: store.info, levelCap: store.levelCap, recordAvatar, recordCrewJoin, recordForumReply, recordForumReplyReceived, recordForumThread, recordGame, recordImportedGames };
}
module.exports = { COLLECTION_ACHIEVEMENTS_BACKFILL, PLATFORM_SPECIALIST_COUNT, createProgressionService, isEnriched };

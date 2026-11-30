const { CREW_SHARES } = require('../crew-xp');
const { crews } = require('../db');
function createProgressionBridge({ progression, katalog, activity, events }) {
  function isKatalogContribution(userId, game, result) {
    const entry = result?.entry;
    return entry?.status === 'public' && Number(entry.submittedByUserId) === Number(userId) && Number(entry.sourceGameId) === Number(game?.id);
  }
  function syncKatalogAndRecordProgress(userId, game, options) {
    const katalogResult = katalog.syncGameSafely(userId, game);
    const previous = options?.previous;
    const rating = game.rating ?? null;
    const previousRating = previous?.rating ?? null;
    const isHidden = game.playStatus === 'hidden';
    const wasHidden = previous?.playStatus === 'hidden';
    const visibilityChanged = isHidden !== wasHidden;
    const ratingChanged = (options?.created || previous) && (rating !== previousRating || (visibilityChanged && rating !== null));
    const statusChanged = previous && !wasHidden && !isHidden && previous.playStatus !== game.playStatus;
    if (ratingChanged && rating !== null && !isHidden) activity.recordGameRating(userId, game.id);
    const statusRecorded = statusChanged && activity.recordGameStatus(userId, game.id, game.playStatus);
    if (ratingChanged || statusRecorded || (previous && visibilityChanged)) events.publishPublicActivity();
    return recordGameProgress(userId, game, { ...options, katalogContribution: isKatalogContribution(userId, game, katalogResult) });
  }
  function publishAppEvent(userId, event, payload, options) {
    if (event === 'game-updated' && payload?.game) syncKatalogAndRecordProgress(userId, payload.game, options);
    events.publish(userId, event, payload);
    if(event==='game-updated') for(const memberId of crews.memberIds(payload?.game?.ownerUserId ?? userId)) {
      if(memberId!==userId)events.publish(memberId,'library-changed',{});
    }
  }
  function publishProgression(userId, result, { compact = false } = {}) {
    if (!result?.awards?.length) return;
    const eventAwards = compact ? result.awards.filter(award => award.levels?.length || award.event === 'catalogue_contribution') : result.awards;
    events.publish(userId, 'progression-updated', { progress: result.progress, awards: eventAwards });
    let changed = false;
    for (const award of result.awards) {
      for (const level of award.levels || []) changed = activity.recordLevelUp(userId, level.level, level.title, level.previousTitle) || changed;
      if (award.event === 'catalogue_contribution') changed = activity.recordContribution(userId, award.ref || '') || changed;
    }
    if (changed) events.publishPublicActivity();

    const recipients = new Map();
    for (const award of result.awards) {
      for (const { userId: recipientId, ...share } of award[CREW_SHARES] ?? []) {
        if (!recipients.has(recipientId)) recipients.set(recipientId, []);
        recipients.get(recipientId).push(share);
      }
    }
    for (const [recipientId, awards] of recipients) {
      publishProgression(recipientId, { progress: progression.info(recipientId), awards }, { compact });
    }
  }
  function recordGameProgress(userId, game, options) {
    const result = progression.recordGame(userId, game, options); publishProgression(userId, result); return result;
  }

  return { recordGameProgress, publishProgression, publishAppEvent, syncKatalogAndRecordProgress };
}
module.exports = { createProgressionBridge };

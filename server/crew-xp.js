"use strict";

const CREW_SHARED_EVENT = "crew_shared_xp";
const CREW_SHARES = Symbol("crewShares");

function isShareable(event, amount) {
  return amount > 0 && event !== "crew_joined" && event !== CREW_SHARED_EVENT;
}

function createCrewXp(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_crew_shared_xp_ref ON progression_events(ref)
      WHERE event='${CREW_SHARED_EVENT}';
  `);
  const peers = db.prepare(`
    SELECT peer.user_id AS id
    FROM crew_members AS self JOIN crew_members AS peer ON peer.crew_id=self.crew_id
    WHERE self.user_id=@userId AND peer.user_id<>@userId
      AND (@when IS NULL OR (self.joined_at<=@when AND peer.joined_at<=@when))
    ORDER BY peer.user_id
  `).pluck();
  return function splitCrewXp(userId, amount, when = null) {
    const recipients = peers.all({ userId, when });
    if (!recipients.length) return [];
    // A lone teammate gets half. Two or more split one matching award.
    const share = amount / Math.max(2, recipients.length);
    return recipients.map(recipientId => ({ userId: recipientId, amount: share }));
  };
}

module.exports = { CREW_SHARED_EVENT, CREW_SHARES, createCrewXp, isShareable };

// Write side for the analytics consumers that react to match.completed.
// All writes are increments, so they take a `db` client and are only safe
// inside runOncePostgres (see packages/data/streams/idempotency.js).
export class MatchStatsRepository {
  /**
   * Circles containing at least two of the given users.
   * → Map<circleId, memberIds[]> (memberIds ⊆ userIds)
   */
  async findSharedCircles(userIds, db) {
    throw new Error("findSharedCircles(userIds, db) not implemented");
  }

  /**
   * Add one match to a pair's record within a circle. userA/userB may be in
   * any order; the repo canonicalises them (and swaps the win counts).
   * @param {{ aWins: number, bWins: number, draws: number }} delta  relative to (userA, userB)
   * → void
   */
  async incrementHeadToHead(circleId, userA, userB, gameId, delta, db) {
    throw new Error("incrementHeadToHead(circleId, userA, userB, gameId, delta, db) not implemented");
  }

  /** circles.stats[gameId].matchesPlayed += 1, lastMatchAt = completedAt. → void */
  async incrementCircleMatch(circleId, gameId, completedAt, db) {
    throw new Error("incrementCircleMatch(circleId, gameId, completedAt, db) not implemented");
  }
}

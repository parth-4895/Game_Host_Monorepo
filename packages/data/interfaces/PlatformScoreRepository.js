export class PlatformScoreRepository {
  /**
   * Add points to a user's platform score (creating the row if needed).
   * @param {{ points: number, won: boolean }} delta
   * → { score: number }
   */
  async applyMatchResult(userId, delta, db) {
    throw new Error("applyMatchResult(userId, delta, db) not implemented");
  }

  /**
   * Copy the authoritative Postgres scores for these users into the Redis
   * ranking with ZADD (absolute values, so repeating it is harmless). → void
   */
  async syncCache(userIds) {
    throw new Error("syncCache(userIds) not implemented");
  }

  /** → Array<{ userId, score, rank }> best first */
  async getTop(limit) {
    throw new Error("getTop(limit) not implemented");
  }

  /** → { score, matchesPlayed, wins } | null */
  async getUserScore(userId) {
    throw new Error("getUserScore(userId) not implemented");
  }
}

export class LeaderboardRepository {
  /**
   * Submit a score for a user/game/leaderboard‑type combination.
   * If the new value is a personal best, it replaces the old one.
   * For 'time' type: lower value is better.
   * 
   * @param {string} userId
   * @param {string} gameId
   * @param {'score'|'wins'|'time'|'streak'} type
   * @param {number} value     raw game score (e.g. 45 seconds for time)
   * @param {object} [metadata]
   * @returns {Promise<{storedScore: number, improved: boolean}>}
   */
  async submitEntry(userId, gameId, type, value, metadata = {}) {
    throw new Error('Not implemented');
  }

  /**
   * Global leaderboard (all players) – paginated.
   * Ranks are 1‑based global positions.
   */
  async getGlobal(gameId, type, limit = 20, offset = 0) {
    throw new Error('Not implemented');
  }

  /**
   * Friends leaderboard – returns the given friends ranked
   * **relative to each other** (1‑based), sorted best → worst.
   * Only friends who have a recorded score are included.
   * 
   * @param {string} gameId
   * @param {string} type
   * @param {string[]} friendUserIds
   * @returns {Promise<Array<{userId, value, rank, metadata, displayName?}>>}
   */
  async getFriendRanking(gameId, type, friendUserIds) {
    throw new Error('Not implemented');
  }

  /**
   * Get a single user’s **global** rank (or null if no score).
   * @returns {Promise<{rank: number, value: number} | null>}
   */
  async getUserRank(userId, gameId, type) {
    throw new Error('Not implemented');
  }

  /**
   * Get a user’s current personal best (or null).
   * @returns {Promise<{value: number, metadata: object, playedAt: Date} | null>}
   */
  async getUserBest(userId, gameId, type) {
    throw new Error('Not implemented');
  }

  /**
   * History of a user’s scores for a game/type.
   * 
   * V1: with a best‑score‑only table, this returns an array
   * containing only the current personal best (or empty).
   * V2: when a score‑submissions log table is added, this will
   * return the full chronological list.
   */
  async getUserHistory(userId, gameId, type, limit = 20) {
    throw new Error('Not implemented');
  }
}
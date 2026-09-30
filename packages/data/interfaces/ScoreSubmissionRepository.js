// Append-only log of every singleplayer score submission. leaderboard_scores
// keeps only the best, this keeps history so a flagged best can be undone.
export class ScoreSubmissionRepository {
  /**
   * @param {{ userId, gameId, leaderboardType, value, sessionId, sessionDurationMs, metadata }} submission
   * → { id, submittedAt }
   */
  async create(submission) {
    throw new Error("create(submission) not implemented");
  }

  /** → void */
  async markFlagged(submissionId, db) {
    throw new Error("markFlagged(submissionId, db) not implemented");
  }

  /**
   * Best still-accepted submission for one board ('time' → lowest).
   * @param {{ excludeId?: string }} [opts]
   * → { value, metadata, submittedAt } | null
   */
  async getBestAccepted(userId, gameId, leaderboardType, opts, db) {
    throw new Error("getBestAccepted(userId, gameId, leaderboardType, opts, db) not implemented");
  }

  /** How many submissions this user made for this game since `since` (Date). → number */
  async countSince(userId, gameId, since) {
    throw new Error("countSince(userId, gameId, since) not implemented");
  }

  /**
   * The user's own recent submissions for one game, newest first.
   * → Array<{ id, value, status, sessionDurationMs, submittedAt }>
   */
  async listRecentByUser(userId, gameId, limit) {
    throw new Error("listRecentByUser(userId, gameId, limit) not implemented");
  }

  /**
   * Summary of the most recent `sampleSize` accepted values for one board.
   * → { n, mean, sd, median, mad }
   */
  async getDistribution(gameId, leaderboardType, sampleSize) {
    throw new Error("getDistribution(gameId, leaderboardType, sampleSize) not implemented");
  }
}

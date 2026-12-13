export class AnomalyFlagRepository {
  /**
   * Record a flag for a submission. Idempotent: a second call for the same
   * submission is a no-op.
   * @param {{ submissionId, userId, gameId, leaderboardType, value, reasons: string[], detectorResults: object[] }} flag
   * → flag id, or null if that submission was already flagged
   */
  async createFlag(flag, db) {
    throw new Error("createFlag(flag, db) not implemented");
  }

  /** → Array<flag> oldest first, for a moderation queue */
  async listOpen(limit) {
    throw new Error("listOpen(limit) not implemented");
  }
}

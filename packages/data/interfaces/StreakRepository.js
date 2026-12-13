// Streak rows are read and written inside a caller-owned transaction, so
// every method takes an optional `db` (a pg PoolClient) and defaults to the pool.
//
// Streak shape (camelCase, dates as Date | null):
// { userId, gameId, currentLength, longestLength, lastQualifyingSessionAt,
//   lastExtendedAt, expiresAt, graceTokens }
export class StreakRepository {
  /** → Streak | null */
  async get(userId, gameId, db) {
    throw new Error("get(userId, gameId, db) not implemented");
  }

  /** SELECT ... FOR UPDATE — only meaningful inside a transaction. → Streak | null */
  async getForUpdate(userId, gameId, db) {
    throw new Error("getForUpdate(userId, gameId, db) not implemented");
  }

  /** Insert or overwrite the whole row. → void */
  async upsert(userId, gameId, streak, db) {
    throw new Error("upsert(userId, gameId, streak, db) not implemented");
  }

  /** Top every streak's grace tokens back up to `max`. → number of rows changed */
  async refillGraceTokens(max) {
    throw new Error("refillGraceTokens(max) not implemented");
  }
}

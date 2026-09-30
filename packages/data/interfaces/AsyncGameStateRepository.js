// Persistence for async (turn-by-turn) matches.
//
// Match shape (camelCase, dates as epoch ms):
// { matchId, gameId, gameVersion, status: 'active'|'completed', playerIds, resignedIds,
//   winnerIds, currentTurnUserId, state, version, moveCount,
//   createdAt, updatedAt, completedAt }
//
// Writes that change a match take a `db` client so the caller can wrap
// "read FOR UPDATE → decide → write" in one transaction.
export class AsyncGameStateRepository {
  /** @param {{ gameId, gameVersion, playerIds, currentTurnUserId, state }} match → Match */
  async create(match) {
    throw new Error("create(match) not implemented");
  }

  /** → Match | null */
  async get(matchId) {
    throw new Error("get(matchId) not implemented");
  }

  /** SELECT ... FOR UPDATE — only meaningful inside a transaction. → Match | null */
  async getForUpdate(matchId, db) {
    throw new Error("getForUpdate(matchId, db) not implemented");
  }

  /** Active matches the user plays in, most recently updated first. → Match[] */
  async listActiveForUser(userId, gameId, limit) {
    throw new Error("listActiveForUser(userId, gameId, limit) not implemented");
  }

  /**
   * Overwrite the mutable fields of a match (bumping updated_at).
   * @param {{ status, resignedIds, winnerIds, currentTurnUserId, state, version, moveCount }} fields
   * → Match
   */
  async update(matchId, fields, db) {
    throw new Error("update(matchId, fields, db) not implemented");
  }

  /** Active matches unchanged since before cutoffMs, idlest first. → Match[] */
  async listActiveIdleSince(cutoffMs, limit) {
    throw new Error("listActiveIdleSince(cutoffMs, limit) not implemented");
  }

  /** update() only if the match is still at expectedVersion. → Match | null */
  async updateIfVersion(matchId, expectedVersion, fields, db) {
    throw new Error("updateIfVersion(matchId, expectedVersion, fields, db) not implemented");
  }

  /** Append one move to the log. → void */
  async appendMove(matchId, { seq, userId, move }, db) {
    throw new Error("appendMove(matchId, move, db) not implemented");
  }
}

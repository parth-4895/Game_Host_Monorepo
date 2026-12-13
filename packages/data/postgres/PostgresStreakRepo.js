import { StreakRepository } from '../interfaces/StreakRepository.js';

const COLUMNS = `user_id, game_id, current_length, longest_length,
  last_qualifying_session_at, last_extended_at, expires_at, grace_tokens`;

function toStreak(row) {
  if (!row) return null;
  return {
    userId: row.user_id,
    gameId: row.game_id,
    currentLength: row.current_length,
    longestLength: row.longest_length,
    lastQualifyingSessionAt: row.last_qualifying_session_at,
    lastExtendedAt: row.last_extended_at,
    expiresAt: row.expires_at,
    graceTokens: row.grace_tokens,
  };
}

export class PostgresStreakRepo extends StreakRepository {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  async get(userId, gameId, db = this.pool) {
    const { rows } = await db.query(
      `SELECT ${COLUMNS} FROM streaks WHERE user_id = $1 AND game_id = $2`,
      [userId, gameId],
    );
    return toStreak(rows[0]);
  }

  async getForUpdate(userId, gameId, db = this.pool) {
    const { rows } = await db.query(
      `SELECT ${COLUMNS} FROM streaks WHERE user_id = $1 AND game_id = $2 FOR UPDATE`,
      [userId, gameId],
    );
    return toStreak(rows[0]);
  }

  async upsert(userId, gameId, streak, db = this.pool) {
    await db.query(
      `INSERT INTO streaks (${COLUMNS}, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (user_id, game_id) DO UPDATE SET
         current_length             = EXCLUDED.current_length,
         longest_length             = EXCLUDED.longest_length,
         last_qualifying_session_at = EXCLUDED.last_qualifying_session_at,
         last_extended_at           = EXCLUDED.last_extended_at,
         expires_at                 = EXCLUDED.expires_at,
         grace_tokens               = EXCLUDED.grace_tokens,
         updated_at                 = now()`,
      [
        userId,
        gameId,
        streak.currentLength,
        streak.longestLength,
        streak.lastQualifyingSessionAt,
        streak.lastExtendedAt,
        streak.expiresAt,
        streak.graceTokens,
      ],
    );
  }

  async refillGraceTokens(max) {
    const { rowCount } = await this.pool.query(
      `UPDATE streaks SET grace_tokens = $1, updated_at = now()
       WHERE grace_tokens < $1`,
      [max],
    );
    return rowCount;
  }
}

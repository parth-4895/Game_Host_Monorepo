import { AsyncGameStateRepository } from '../interfaces/AsyncGameStateRepository.js';

const COLUMNS = `id, game_id, game_version, release_id, status, player_ids, resigned_ids, winner_ids,
  current_turn_user_id, state, version, move_count, created_at, updated_at, completed_at`;

const ms = (d) => (d == null ? null : new Date(d).getTime());

function toMatch(r) {
  return {
    matchId: r.id,
    gameId: r.game_id,
    gameVersion: r.game_version,
    releaseId: r.release_id,
    status: r.status,
    playerIds: r.player_ids,
    resignedIds: r.resigned_ids,
    winnerIds: r.winner_ids,
    currentTurnUserId: r.current_turn_user_id,
    state: r.state,
    version: r.version,
    moveCount: r.move_count,
    createdAt: ms(r.created_at),
    updatedAt: ms(r.updated_at),
    completedAt: ms(r.completed_at),
  };
}

export class PostgresAsyncGameStateRepo extends AsyncGameStateRepository {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  async create({ matchId = null, gameId, gameVersion = null, releaseId = null, playerIds, currentTurnUserId, state = {} }) {
    const { rows } = await this.pool.query(
      `INSERT INTO async_matches (game_id, game_version, player_ids, current_turn_user_id, state, release_id, id)
       VALUES ($1, $2, $3::uuid[], $4, $5, $6, COALESCE($7::uuid,gen_random_uuid()))
       RETURNING ${COLUMNS}`,
      [gameId, gameVersion, playerIds, currentTurnUserId, JSON.stringify(state), releaseId, matchId],
    );
    return toMatch(rows[0]);
  }

  async get(matchId) {
    const { rows } = await this.pool.query(
      `SELECT ${COLUMNS} FROM async_matches WHERE id = $1`,
      [matchId],
    );
    return rows[0] ? toMatch(rows[0]) : null;
  }

  async getForUpdate(matchId, db = this.pool) {
    const { rows } = await db.query(
      `SELECT ${COLUMNS} FROM async_matches WHERE id = $1 FOR UPDATE`,
      [matchId],
    );
    return rows[0] ? toMatch(rows[0]) : null;
  }

  async listActiveForUser(userId, gameId, limit = 50) {
    const { rows } = await this.pool.query(
      `SELECT ${COLUMNS} FROM async_matches
       WHERE player_ids @> ARRAY[$1]::uuid[]
         AND game_id = $2
         AND status = 'active'
       ORDER BY updated_at DESC
       LIMIT $3`,
      [userId, gameId, limit],
    );
    return rows.map(toMatch);
  }

  /** Active matches unchanged since before `cutoffMs` (epoch ms), idlest first (the turn sweep). */
  async listActiveIdleSince(cutoffMs, limit = 100) {
    const { rows } = await this.pool.query(
      `SELECT ${COLUMNS} FROM async_matches
       WHERE status = 'active' AND updated_at < to_timestamp($1 / 1000.0)
       ORDER BY updated_at
       LIMIT $2`,
      [cutoffMs, limit],
    );
    return rows.map(toMatch);
  }

  async update(matchId, f, db = this.pool) {
    const { rows } = await db.query(
      `UPDATE async_matches
       SET status = $2,
           resigned_ids = $3::uuid[],
           winner_ids = $4::uuid[],
           current_turn_user_id = $5,
           state = $6,
           version = $7,
           move_count = $8,
           updated_at = now(),
           completed_at = CASE WHEN $2 = 'completed' THEN COALESCE(completed_at, now()) END
       WHERE id = $1
       RETURNING ${COLUMNS}`,
      [
        matchId,
        f.status,
        f.resignedIds,
        f.winnerIds,
        f.currentTurnUserId,
        JSON.stringify(f.state ?? {}),
        f.version,
        f.moveCount,
      ],
    );
    return toMatch(rows[0]);
  }

  /**
   * update(), but only if the match is still at expectedVersion (compare-and-set): the
   * game-server computed the fields from that version. → Match | null (it changed meanwhile)
   */
  async updateIfVersion(matchId, expectedVersion, f, db = this.pool) {
    const { rows } = await db.query(
      `UPDATE async_matches
       SET status = $2,
           resigned_ids = $3::uuid[],
           winner_ids = $4::uuid[],
           current_turn_user_id = $5,
           state = $6,
           version = $7,
           move_count = $8,
           updated_at = now(),
           completed_at = CASE WHEN $2 = 'completed' THEN COALESCE(completed_at, now()) END
       WHERE id = $1 AND version = $9
       RETURNING ${COLUMNS}`,
      [
        matchId,
        f.status,
        f.resignedIds,
        f.winnerIds,
        f.currentTurnUserId,
        JSON.stringify(f.state ?? {}),
        f.version,
        f.moveCount,
        expectedVersion,
      ],
    );
    return rows[0] ? toMatch(rows[0]) : null;
  }

  async appendMove(matchId, { seq, userId, move }, db = this.pool) {
    await db.query(
      `INSERT INTO async_moves (match_id, seq, user_id, move) VALUES ($1, $2, $3, $4)`,
      [matchId, seq, userId, JSON.stringify(move ?? null)],
    );
  }
}

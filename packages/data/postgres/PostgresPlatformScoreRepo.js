import { PlatformScoreRepository } from '../interfaces/PlatformScoreRepository.js';

const CACHE_KEY = 'lb:platform';

export class PostgresPlatformScoreRepo extends PlatformScoreRepository {
  constructor(pool, redis) {
    super();
    this.pool = pool;
    this.redis = redis;
  }

  async applyMatchResult(userId, { points, won }, db = this.pool) {
    const { rows } = await db.query(
      `INSERT INTO platform_scores (user_id, score, matches_played, wins)
       VALUES ($1, $2, 1, $3)
       ON CONFLICT (user_id) DO UPDATE SET
         score          = platform_scores.score + EXCLUDED.score,
         matches_played = platform_scores.matches_played + 1,
         wins           = platform_scores.wins + EXCLUDED.wins,
         updated_at     = now()
       RETURNING score`,
      [userId, points, won ? 1 : 0],
    );
    return { score: Number(rows[0].score) };
  }

  // Postgres is the source of truth. The Redis ZSET is refreshed with
  // absolute values rather than ZINCRBY, so a crash between the Postgres
  // commit and this call can be healed by simply calling it again.
  async syncCache(userIds) {
    if (userIds.length === 0) return;
    const { rows } = await this.pool.query(
      `SELECT user_id, score FROM platform_scores WHERE user_id = ANY($1::uuid[])`,
      [userIds],
    );
    if (rows.length === 0) return;

    try {
      const args = rows.flatMap((r) => [Number(r.score), r.user_id]);
      await this.redis.zadd(CACHE_KEY, ...args);
    } catch (err) {
      console.warn('[PostgresPlatformScoreRepo] cache sync failed', err);
    }
  }

  async getTop(limit = 20) {
    const { rows } = await this.pool.query(
      `SELECT user_id, score FROM platform_scores ORDER BY score DESC LIMIT $1`,
      [limit],
    );
    return rows.map((r, i) => ({ userId: r.user_id, score: Number(r.score), rank: i + 1 }));
  }

  async getUserScore(userId) {
    const { rows } = await this.pool.query(
      `SELECT score, matches_played, wins FROM platform_scores WHERE user_id = $1`,
      [userId],
    );
    if (rows.length === 0) return null;
    return {
      score: Number(rows[0].score),
      matchesPlayed: rows[0].matches_played,
      wins: rows[0].wins,
    };
  }
}

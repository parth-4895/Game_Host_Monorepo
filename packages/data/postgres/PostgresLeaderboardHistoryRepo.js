// packages/data/postgres/PostgresLeaderboardRepo.js

import { LeaderboardRepository } from '../interfaces/LeaderboardRepository.js';

export class PostgresLeaderboardRepo extends LeaderboardRepository {
  constructor(pool, redis) {
    super();
    this.pool = pool;
    this.redis = redis;
  }

  _key(gameId, type) {
    return `lb:${gameId}:${type}`;
  }

  /**
   * Make sure the Redis sorted set for a board exists before reading it or
   * adding to it. A missing key (cold start, eviction, Redis restart) is
   * rebuilt from Postgres — otherwise reads would show an empty board and a
   * ZADD would create a partial set containing only one player.
   */
  async _ensureCache(gameId, type) {
    try {
      if (await this.redis.exists(this._key(gameId, type))) return;
      await this.rebuildCache(gameId, type);
    } catch (err) {
      console.warn(`[PostgresLeaderboardRepo] cache warm failed for ${gameId}:${type}`, err);
    }
  }

  async returnMaxLimit(){

    const MAX_LIMIT = 5000;
    const count = await this.pool.query(
      `SELECT COUNT(*)
      FROM leaderboard_scores`
    );

    if(!count.rows[0].count){
      return 0;
    }
    if(count.rows[0].count<MAX_LIMIT)
    return count.rows[0].count;

    return MAX_LIMIT;
  }


  // ──────────────────────────────────────────────
  //  1. Submit or update a personal best
  // ──────────────────────────────────────────────
  async submitEntry(userId, gameId, type, value, metadata = {}) {
    // For time‑based games: lower is better → invert for Redis
    const lowerIsBetter = (type === 'time');
    const redisScore = lowerIsBetter ? -value : value;

    // Atomic upsert in Postgres – single row per user/game/type
    const result = await this.pool.query(
      `INSERT INTO leaderboard_scores 
         (user_id, game_id, leaderboard_type, score, metadata, played_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (user_id, game_id, leaderboard_type)
       DO UPDATE SET
         score = ${lowerIsBetter
           ? 'LEAST(leaderboard_scores.score, EXCLUDED.score)'
           : 'GREATEST(leaderboard_scores.score, EXCLUDED.score)'},
         played_at  = NOW(),
         updated_at = NOW(),
         metadata   = CASE 
           WHEN ${lowerIsBetter
             ? 'EXCLUDED.score < leaderboard_scores.score'
             : 'EXCLUDED.score > leaderboard_scores.score'}
           THEN EXCLUDED.metadata
           ELSE leaderboard_scores.metadata
         END
       RETURNING score, updated_at`,
      [userId, gameId, type, value, JSON.stringify(metadata)]
    );

    const storedScore = result.rows[0].score;
    const scoreImproved = storedScore === value;  // means insert or actual improvement

    // Update Redis cache only if the personal best really changed.
    // If the board isn't cached yet, a rebuild (which already includes this
    // row) replaces the ZADD so we never create a one-player partial set.
    if (scoreImproved) {
      try {
        if (await this.redis.exists(this._key(gameId, type))) {
          await this.redis.zadd(this._key(gameId, type), redisScore, userId);
        } else {
          await this.rebuildCache(gameId, type);
        }
      } catch (err) {
        // Redis failure is non‑fatal; the score is safely in Postgres
        console.warn(`Redis leaderboard update failed for ${userId} in ${gameId}:${type}`, err);
      }
    }

    return { storedScore, improved: scoreImproved };
  }

  // ──────────────────────────────────────────────
  //  2. Global leaderboard – paginated
  //     Ranks are 1‑based global positions
  // ──────────────────────────────────────────────
  async getGlobal(gameId, type, limit = 20, offset = 0) {
    await this._ensureCache(gameId, type);
    const key = `lb:${gameId}:${type}`;
    // Highest score = best; for time we already stored negative values
    const userIds = await this.redis.zrevrange(key, offset, offset + limit - 1);
    if (userIds.length === 0) return [];

    // Fetch user details + scores from Postgres
    const { rows } = await this.pool.query(
      `SELECT u.id, u.display_name, u.avatar_url, ls.score, ls.metadata, ls.played_at
       FROM leaderboard_scores ls
       JOIN users u ON u.id = ls.user_id
       WHERE ls.game_id = $1
         AND ls.leaderboard_type = $2
         AND ls.user_id = ANY($3::uuid[])
       ORDER BY ls.score ${type === 'time' ? 'ASC' : 'DESC'}`,
      [gameId, type, userIds]
    );

    // Build map for fast look‑up while preserving Redis order
    const userMap = new Map(rows.map(r => [r.id, r]));

    return userIds
      .map((uid, idx) => {
        const user = userMap.get(uid);
        if (!user) return null;
        return {
          userId: user.id,
          displayName: user.display_name,
          avatarUrl: user.avatar_url,
          value: user.score,
          rank: offset + idx + 1,          // global rank
          metadata: user.metadata,
          playedAt: user.played_at,
        };
      })
      .filter(Boolean);
  }

  // ──────────────────────────────────────────────
  //  3. Friends ranking – relative rank among friends
  // ──────────────────────────────────────────────
  async getFriendRanking(gameId, type, friendUserIds) {
    if (friendUserIds.length === 0) return [];
    await this._ensureCache(gameId, type);

    const key = `lb:${gameId}:${type}`;
    // Fetch all friends' scores from Redis in one round‑trip
    const pipeline = this.redis.pipeline();
    friendUserIds.forEach(uid => pipeline.zscore(key, uid));
    const results = await pipeline.exec();

    // Collect user → redisScore
    const entries = [];
    for (let i = 0; i < friendUserIds.length; i++) {
      const uid = friendUserIds[i];
      const scoreStr = results[i][1];      // ZSCORE returns string or null
      if (scoreStr === null) continue;     // friend hasn't played yet
      entries.push({ userId: uid, redisScore: parseFloat(scoreStr) });
    }

    // Sort best → worst:
    // For all types, higher Redis score = better (because we inverted time)
    entries.sort((a, b) => b.redisScore - a.redisScore);
    if (entries.length === 0) return [];

    // Assign relative ranks
    const ranked = entries.map((entry, idx) => ({
      ...entry,
      rank: idx + 1,                       // relative rank
    }));

    // Enrich with user details + raw score value from Postgres
    const userIds = ranked.map(r => r.userId);
    const { rows } = await this.pool.query(
      `SELECT u.id, u.display_name, u.avatar_url, ls.score, ls.metadata, ls.played_at
       FROM leaderboard_scores ls
       JOIN users u ON u.id = ls.user_id
       WHERE ls.game_id = $1
         AND ls.leaderboard_type = $2
         AND ls.user_id = ANY($3::uuid[])`,
      [gameId, type, userIds]
    );
    const userMap = new Map(rows.map(r => [r.id, r]));

    return ranked
      .map(entry => {
        const user = userMap.get(entry.userId);
        if (!user) return null;
        return {
          userId: user.id,
          displayName: user.display_name,
          avatarUrl: user.avatar_url,
          value: user.score,               // raw game value (time in seconds, etc.)
          rank: entry.rank,
          metadata: user.metadata,
          playedAt: user.played_at,
        };
      })
      .filter(Boolean);
  }

  // ──────────────────────────────────────────────
  //  4. Global rank of a single user
  // ──────────────────────────────────────────────
  async getUserRank(userId, gameId, type) {
    await this._ensureCache(gameId, type);
    const key = `lb:${gameId}:${type}`;
    // ZREVRANK: highest score → rank 0 (so add 1)
    const rank = await this.redis.zrevrank(key, userId);
    if (rank === null) return null;

    // Also return the current score value for convenience
    const scoreStr = await this.redis.zscore(key, userId);
    const redisScore = parseFloat(scoreStr);
    // Convert back to raw value for display
    const value = (type === 'time') ? -redisScore : redisScore;

    return { rank: rank + 1, value };
  }

  // ──────────────────────────────────────────────
  //  5. Personal best for a user
  // ──────────────────────────────────────────────
  async getUserBest(userId, gameId, type) {
    const { rows } = await this.pool.query(
      `SELECT score, metadata, played_at
       FROM leaderboard_scores
       WHERE user_id = $1 AND game_id = $2 AND leaderboard_type = $3`,
      [userId, gameId, type]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      value: row.score,
      metadata: row.metadata,
      playedAt: row.played_at,
    };
  }

  // ──────────────────────────────────────────────
  //  6. Score history – currently just the best score
  // ──────────────────────────────────────────────
  async getUserHistory(userId, gameId, type, limit = 20) {
    const best = await this.getUserBest(userId, gameId, type);
    return best ? [best] : [];
  }

  // ──────────────────────────────────────────────
  //  7. Undo a flagged personal best (anomaly-worker)
  // ──────────────────────────────────────────────
  /**
   * If the stored best is still exactly `flaggedValue`, replace it with
   * `replacement` ({ value, metadata, submittedAt } from the submissions
   * log) or delete the row when there's nothing to fall back to. If the
   * stored best is something else (a later legit score beat it, or it was
   * already reverted) nothing changes.
   *
   * Runs on the caller's transaction client; call syncCacheEntry after commit.
   * @returns {Promise<{ changed: boolean }>}
   */
  async revertBestIfMatches(userId, gameId, type, flaggedValue, replacement, db = this.pool) {
    const { rows } = await db.query(
      `SELECT score FROM leaderboard_scores
       WHERE user_id = $1 AND game_id = $2 AND leaderboard_type = $3
       FOR UPDATE`,
      [userId, gameId, type]
    );
    if (rows.length === 0 || rows[0].score !== flaggedValue) return { changed: false };

    if (replacement) {
      await db.query(
        `UPDATE leaderboard_scores
         SET score = $4, metadata = $5, played_at = $6, updated_at = NOW()
         WHERE user_id = $1 AND game_id = $2 AND leaderboard_type = $3`,
        [userId, gameId, type, replacement.value, JSON.stringify(replacement.metadata ?? {}), replacement.submittedAt]
      );
    } else {
      await db.query(
        `DELETE FROM leaderboard_scores
         WHERE user_id = $1 AND game_id = $2 AND leaderboard_type = $3`,
        [userId, gameId, type]
      );
    }
    return { changed: true };
  }

  /**
   * Copy one user's current Postgres best into the Redis board (or remove
   * them if they have none). Reads Postgres every time, so calling it again
   * after a crash is always safe. A board that isn't cached is left alone;
   * the next read rebuilds it from Postgres anyway.
   */
  async syncCacheEntry(userId, gameId, type) {
    const key = this._key(gameId, type);
    try {
      if (!(await this.redis.exists(key))) return;
      const best = await this.getUserBest(userId, gameId, type);
      if (!best) {
        await this.redis.zrem(key, userId);
      } else {
        await this.redis.zadd(key, type === 'time' ? -best.value : best.value, userId);
      }
    } catch (err) {
      console.warn(`[PostgresLeaderboardRepo] cache sync failed for ${userId} in ${gameId}:${type}`, err);
    }
  }

  // ──────────────────────────────────────────────
  //  8. Optional helper: rebuild cache from Postgres
  // ──────────────────────────────────────────────
  async rebuildCache(gameId, type) {
    const lowerIsBetter = (type === 'time');
    const { rows } = await this.pool.query(
      `SELECT user_id, score FROM leaderboard_scores
       WHERE game_id = $1 AND leaderboard_type = $2`,
      [gameId, type]
    );

    const key = `lb:${gameId}:${type}`;
    const multi = this.redis.multi();
    multi.del(key);
    for (const row of rows) {
      const redisScore = lowerIsBetter ? -row.score : row.score;
      multi.zadd(key, redisScore, row.user_id);
    }
    await multi.exec();
    return rows.length;
  }
}


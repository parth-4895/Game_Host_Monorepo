import { ScoreSubmissionRepository } from '../interfaces/ScoreSubmissionRepository.js';

export class PostgresScoreSubmissionRepo extends ScoreSubmissionRepository {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  async create({ userId, gameId, leaderboardType, value, sessionId = null, sessionDurationMs = null, metadata = {}, releaseId = null }) {
    const { rows } = await this.pool.query(
      `INSERT INTO score_submissions
         (user_id, game_id, leaderboard_type, value, session_id, session_duration_ms, metadata, release_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, submitted_at`,
      [userId, gameId, leaderboardType, value, sessionId, sessionDurationMs, JSON.stringify(metadata), releaseId],
    );
    return { id: rows[0].id, submittedAt: rows[0].submitted_at };
  }

  async markFlagged(submissionId, db = this.pool) {
    await db.query(
      `UPDATE score_submissions SET status = 'flagged' WHERE id = $1`,
      [submissionId],
    );
  }

  async getBestAccepted(userId, gameId, leaderboardType, { excludeId = null } = {}, db = this.pool) {
    const order = leaderboardType === 'time' ? 'ASC' : 'DESC';
    const { rows } = await db.query(
      `SELECT value, metadata, submitted_at
       FROM score_submissions
       WHERE user_id = $1 AND game_id = $2 AND leaderboard_type = $3
         AND status = 'accepted'
         AND ($4::uuid IS NULL OR id <> $4::uuid)
       ORDER BY value ${order}, submitted_at ASC
       LIMIT 1`,
      [userId, gameId, leaderboardType, excludeId],
    );
    if (rows.length === 0) return null;
    return { value: rows[0].value, metadata: rows[0].metadata, submittedAt: rows[0].submitted_at };
  }

  async countSince(userId, gameId, since) {
    const { rows } = await this.pool.query(
      `SELECT count(*)::int AS n
       FROM score_submissions
       WHERE user_id = $1 AND game_id = $2 AND submitted_at >= $3`,
      [userId, gameId, since],
    );
    return rows[0].n;
  }

  async listRecentByUser(userId, gameId, limit = 20) {
    const { rows } = await this.pool.query(
      `SELECT id, value, status, session_duration_ms, submitted_at
       FROM score_submissions
       WHERE user_id = $1 AND game_id = $2
       ORDER BY submitted_at DESC
       LIMIT $3`,
      [userId, gameId, limit],
    );
    return rows.map((r) => ({
      id: r.id,
      value: r.value,
      status: r.status,
      sessionDurationMs: r.session_duration_ms,
      submittedAt: r.submitted_at,
    }));
  }

  // Median and MAD (median absolute deviation) are reported alongside
  // mean/sd because score distributions are usually skewed and a single
  // cheater's outlier drags the mean/sd far more than the median/MAD.
  async getDistribution(gameId, leaderboardType, sampleSize = 5000) {
    const { rows } = await this.pool.query(
      `WITH sample AS (
         SELECT value FROM score_submissions
         WHERE game_id = $1 AND leaderboard_type = $2 AND status = 'accepted'
         ORDER BY submitted_at DESC
         LIMIT $3
       ),
       summary AS (
         SELECT count(*)::int AS n,
                avg(value) AS mean,
                stddev_samp(value) AS sd,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY value) AS median
         FROM sample
       )
       SELECT summary.*,
              (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(sample.value - summary.median))
               FROM sample) AS mad
       FROM summary`,
      [gameId, leaderboardType, sampleSize],
    );
    const r = rows[0];
    return {
      n: r.n,
      mean: r.mean === null ? null : Number(r.mean),
      sd: r.sd === null ? null : Number(r.sd),
      median: r.median === null ? null : Number(r.median),
      mad: r.mad === null ? null : Number(r.mad),
    };
  }
}

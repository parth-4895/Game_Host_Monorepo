import { AnomalyFlagRepository } from '../interfaces/AnomalyFlagRepository.js';

export class PostgresAnomalyFlagRepo extends AnomalyFlagRepository {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  async createFlag(flag, db = this.pool) {
    const { rows } = await db.query(
      `INSERT INTO anomaly_flags
         (submission_id, user_id, game_id, leaderboard_type, value, reasons, detector_results)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (submission_id) DO NOTHING
       RETURNING id`,
      [
        flag.submissionId,
        flag.userId,
        flag.gameId,
        flag.leaderboardType,
        flag.value,
        flag.reasons,
        JSON.stringify(flag.detectorResults),
      ],
    );
    return rows[0]?.id ?? null;
  }

  async listOpen(limit = 50) {
    const { rows } = await this.pool.query(
      `SELECT id, submission_id, user_id, game_id, leaderboard_type, value,
              reasons, detector_results, created_at
       FROM anomaly_flags
       WHERE status = 'open'
       ORDER BY created_at
       LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({
      id: r.id,
      submissionId: r.submission_id,
      userId: r.user_id,
      gameId: r.game_id,
      leaderboardType: r.leaderboard_type,
      value: r.value,
      reasons: r.reasons,
      detectorResults: r.detector_results,
      createdAt: r.created_at,
    }));
  }
}

// Acts on a "flagged" verdict: record the flag, mark the submission, and —
// if the flagged score is currently the player's public best — silently put
// their best back to the highest score they got legitimately.
//
// Idempotent without a processed_events row: anomaly_flags.submission_id is
// UNIQUE, marking a row 'flagged' twice is harmless, and revertBestIfMatches
// only acts while the stored best still equals the flagged value. Every
// step can simply run again on redelivery.

export class FlagManager {
  constructor({ pool, anomalyFlagRepo, scoreSubmissionRepo, leaderboardRepo }) {
    this.pool = pool;
    this.anomalyFlagRepo = anomalyFlagRepo;
    this.scoreSubmissionRepo = scoreSubmissionRepo;
    this.leaderboardRepo = leaderboardRepo;
  }

  /** → { flagId: string|null, leaderboardChanged: boolean } */
  async flag(submission, verdict) {
    const { submissionId, userId, gameId, leaderboardType, value } = submission;
    const client = await this.pool.connect();
    let flagId;
    let changed;

    try {
      await client.query('BEGIN');

      flagId = await this.anomalyFlagRepo.createFlag({
        submissionId,
        userId,
        gameId,
        leaderboardType,
        value,
        reasons: verdict.reasons,
        detectorResults: verdict.results,
      }, client);

      await this.scoreSubmissionRepo.markFlagged(submissionId, client);

      // Read AFTER marking, so the flagged score can't be picked as its own
      // replacement.
      const replacement = await this.scoreSubmissionRepo.getBestAccepted(
        userId, gameId, leaderboardType, {}, client,
      );
      ({ changed } = await this.leaderboardRepo.revertBestIfMatches(
        userId, gameId, leaderboardType, value, replacement, client,
      ));

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // Always resync (not only when `changed`): if an earlier attempt committed
    // and then died before this line, the retry sees changed=false but the
    // Redis board is still stale.
    await this.leaderboardRepo.syncCacheEntry(userId, gameId, leaderboardType);
    return { flagId, leaderboardChanged: changed };
  }
}

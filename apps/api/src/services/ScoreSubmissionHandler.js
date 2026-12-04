// apps/api/src/services/ScoreSubmissionHandler.js
//
// Server-authoritative singleplayer score submission:
//   1. log the submission (score_submissions) — history the anomaly worker
//      needs to undo a flagged best
//   2. record it on the leaderboard immediately (never blocked on detection)
//   3. publish score.submitted for anomaly-worker to check after the fact

export class ScoreSubmissionHandler {
  constructor({ scoreSubmissionRepo, leaderboardRepo, eventEmitter }) {
    this.scoreSubmissionRepo = scoreSubmissionRepo;
    this.leaderboardRepo = leaderboardRepo;
    this.eventEmitter = eventEmitter;
  }

  /**
   * @param {{ userId, gameId, leaderboardType, value: number, sessionId?, sessionDurationMs?, metadata? }} s
   * @returns {Promise<{ submissionId, storedScore, improved }>}
   */
  async submit({ userId, gameId, leaderboardType, value, sessionId = null, sessionDurationMs = null, metadata = {}, releaseId = null }) {
    if (!Number.isFinite(value)) throw new Error('score value must be a finite number');
    if(releaseId)metadata={...metadata,releaseId};

    const { id: submissionId, submittedAt } = await this.scoreSubmissionRepo.create({
      userId, gameId, leaderboardType, value, sessionId, sessionDurationMs, metadata,
      ...(releaseId?{releaseId}:{}),
    });

    const { storedScore, improved } = await this.leaderboardRepo.submitEntry(
      userId, gameId, leaderboardType, value, metadata,
    );

    await this.eventEmitter.scoreSubmitted({
      submissionId, userId, gameId, leaderboardType, value, sessionId, sessionDurationMs,
      submittedAt: new Date(submittedAt).getTime(),
    });

    return { submissionId, storedScore, improved };
  }
}

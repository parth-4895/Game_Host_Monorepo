// "Is this player submitting too fast, or improving too suddenly?"
//
//   rate: more than maxInWindow submissions for one game inside windowMs
//         (scripted clients hammer the endpoint; humans need time to play)
//   jump: this score beats the player's own previous best by jumpRatio×
//         or more (e.g. from 1,000 to 10,000 in one go)

export class VelocityDetector {
  constructor({ scoreSubmissionRepo, windowMs = 60_000, maxInWindow = 5, jumpRatio = 3 }) {
    this.scoreSubmissionRepo = scoreSubmissionRepo;
    this.windowMs = windowMs;
    this.maxInWindow = maxInWindow;
    this.jumpRatio = jumpRatio;
    this.name = 'velocity';
  }

  async detect(submission) {
    const { userId, gameId, leaderboardType, value, submissionId } = submission;
    const since = new Date(new Date(submission.submittedAt ?? Date.now()).getTime() - this.windowMs);

    const [recentCount, previousBest] = await Promise.all([
      this.scoreSubmissionRepo.countSince(userId, gameId, since),
      this.scoreSubmissionRepo.getBestAccepted(userId, gameId, leaderboardType, { excludeId: submissionId }),
    ]);

    const reasons = [];
    let severity = 'none';
    const raise = (level) => {
      if (level === 'high' || severity === 'none') severity = level;
    };

    if (recentCount > this.maxInWindow * 2) {
      raise('high');
      reasons.push(`${recentCount} submissions in ${this.windowMs / 1000}s`);
    } else if (recentCount > this.maxInWindow) {
      raise('medium');
      reasons.push(`${recentCount} submissions in ${this.windowMs / 1000}s`);
    }

    const prev = previousBest?.value;
    let ratio = null;
    if (prev > 0 && value > 0) {
      ratio = leaderboardType === 'time' ? prev / value : value / prev;
      if (ratio >= this.jumpRatio) {
        raise('medium');
        reasons.push(`${ratio.toFixed(1)}× jump over previous best`);
      }
    }

    return {
      detector: this.name,
      severity,
      ...(reasons.length ? { reason: reasons.join('; ') } : {}),
      details: { recentCount, previousBest: prev ?? null, ratio },
    };
  }
}

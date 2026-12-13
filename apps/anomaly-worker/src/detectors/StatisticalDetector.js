// "Is this score implausibly good compared with everyone else's?"
//
// Uses the robust (modified) z-score, 0.6745 · (x − median) / MAD, instead of
// the plain (x − mean) / sd. Score distributions are usually skewed, and a
// plain z-score is dragged by the very outliers it's trying to catch. 3.5 is
// the conventional cut-off for the modified z-score (Iglewicz & Hoaglin).
// Falls back to the plain z-score when MAD is 0 (e.g. most players score
// exactly the same).
//
// Only the "better" direction is suspicious: an unusually bad score isn't
// cheating. For 'time' boards lower is better.

export class StatisticalDetector {
  constructor({ distributionCache, minSamples = 30, threshold = 3.5 }) {
    this.distributionCache = distributionCache;
    this.minSamples = minSamples;
    this.threshold = threshold;
    this.name = 'statistical';
  }

  async detect(submission) {
    const dist = await this.distributionCache.get(submission.gameId, submission.leaderboardType);
    if (!dist || dist.n < this.minSamples) {
      return { detector: this.name, severity: 'none', details: { reason: 'not enough data', n: dist?.n ?? 0 } };
    }

    let z;
    if (dist.mad > 0) z = (0.6745 * (submission.value - dist.median)) / dist.mad;
    else if (dist.sd > 0) z = (submission.value - dist.mean) / dist.sd;
    else z = 0;

    const betterZ = submission.leaderboardType === 'time' ? -z : z;
    const details = { z: betterZ, n: dist.n, median: dist.median, mad: dist.mad };

    if (betterZ >= this.threshold * 2) {
      return { detector: this.name, severity: 'high', reason: `score is ${betterZ.toFixed(1)} robust SDs above normal`, details };
    }
    if (betterZ >= this.threshold) {
      return { detector: this.name, severity: 'medium', reason: `score is ${betterZ.toFixed(1)} robust SDs above normal`, details };
    }
    return { detector: this.name, severity: 'none', details };
  }
}

// Per-board score distribution (median/MAD/mean/sd over the most recent
// accepted submissions), computed in Postgres and cached in Redis for a few
// minutes. The distribution moves slowly, so recomputing it for every single
// submission would be wasted work.

const DEFAULT_TTL_SEC = 600;
const DEFAULT_SAMPLE_SIZE = 5000;

export class ScoreDistributionCache {
  constructor({ redis, scoreSubmissionRepo, ttlSec = DEFAULT_TTL_SEC, sampleSize = DEFAULT_SAMPLE_SIZE }) {
    this.redis = redis;
    this.scoreSubmissionRepo = scoreSubmissionRepo;
    this.ttlSec = ttlSec;
    this.sampleSize = sampleSize;
  }

  _key(gameId, leaderboardType) {
    return `anomaly:dist:${gameId}:${leaderboardType}`;
  }

  /** → { n, mean, sd, median, mad } */
  async get(gameId, leaderboardType) {
    const key = this._key(gameId, leaderboardType);
    try {
      const cached = await this.redis.get(key);
      if (cached) return JSON.parse(cached);
    } catch (err) {
      console.warn('[ScoreDistributionCache] cache read failed', err.message);
    }

    const dist = await this.scoreSubmissionRepo.getDistribution(gameId, leaderboardType, this.sampleSize);
    try {
      await this.redis.set(key, JSON.stringify(dist), 'EX', this.ttlSec);
    } catch (err) {
      console.warn('[ScoreDistributionCache] cache write failed', err.message);
    }
    return dist;
  }
}

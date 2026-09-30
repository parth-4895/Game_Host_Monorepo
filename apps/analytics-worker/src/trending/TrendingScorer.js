// Write side of trending. Each session start adds 1 to today's bucket, both
// globally and for the player's region. Decay is applied when reading
// (RedisGamePopularityRepo.getTrending weights day i by 0.8^i), so the write
// is a plain ZINCRBY and old buckets simply expire.

import { trendingKey, TRENDING_BUCKET_TTL_SEC } from '@game-portal/data';

export class TrendingScorer {
  /**
   * Queue the writes on `multi` (the caller execs it together with its
   * dedupe marker — see runOnceRedis).
   */
  recordSession(multi, gameId, regionCode, at = Date.now()) {
    const scopes = regionCode ? ['global', regionCode] : ['global'];
    for (const scope of scopes) {
      const key = trendingKey(scope, at);
      multi.zincrby(key, 1, gameId);
      multi.expire(key, TRENDING_BUCKET_TTL_SEC);
    }
  }
}

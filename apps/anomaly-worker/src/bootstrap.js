// apps/anomaly-worker/src/bootstrap.js
//
// Separate process from analytics-worker on purpose: a crash or backlog in
// one pipeline never stalls the other.
import Redis from 'ioredis';
import {
  createPool,
  PostgresScoreSubmissionRepo,
  PostgresAnomalyFlagRepo,
  PostgresLeaderboardRepo,
} from '@game-portal/data';

import { ScoreDistributionCache } from './stats/ScoreDistributionCache.js';
import { StatisticalDetector } from './detectors/StatisticalDetector.js';
import { VelocityDetector } from './detectors/VelocityDetector.js';
import { BehaviorDetector } from './detectors/BehaviorDetector.js';
import { AnomalyPipeline } from './pipeline/AnomalyPipeline.js';
import { FlagManager } from './pipeline/FlagManager.js';
import { ScoreSubmissionConsumer } from './consumers/ScoreSubmissionConsumer.js';

export async function bootstrap(config) {
  // ── Connections ────────────────────────────────────────────────────────────
  const pool = createPool(config.DATABASE_URL);

  const redis = new Redis(config.REDIS_URL);
  redis.on('error', (err) => console.error('[Redis] connection error:', err.message));

  // ── Repositories ───────────────────────────────────────────────────────────
  const scoreSubmissionRepo = new PostgresScoreSubmissionRepo(pool);
  const anomalyFlagRepo     = new PostgresAnomalyFlagRepo(pool);
  const leaderboardRepo     = new PostgresLeaderboardRepo(pool, redis);

  // ── Pipeline ───────────────────────────────────────────────────────────────
  const distributionCache = new ScoreDistributionCache({ redis, scoreSubmissionRepo });
  const pipeline = new AnomalyPipeline({
    detectors: [
      new StatisticalDetector({ distributionCache }),
      new VelocityDetector({ scoreSubmissionRepo }),
      new BehaviorDetector(),
    ],
  });
  const flagManager = new FlagManager({ pool, anomalyFlagRepo, scoreSubmissionRepo, leaderboardRepo });

  // ── Stream consumers ───────────────────────────────────────────────────────
  const consumers = [
    new ScoreSubmissionConsumer({ redis, pipeline, flagManager }),
  ];

  return { pool, redis, consumers };
}

// apps/analytics-worker/src/bootstrap.js
//
// One process, two mechanisms:
//   consumers/  Redis Streams, continuous, idempotency-guarded
//   jobs/       BullMQ, scheduled (delayed one-shot or repeating), not stream-driven
import Redis from 'ioredis';
import {
  createPool,
  RedisGamePopularityRepo,
  PostgresStreakRepo,
  PostgresPlatformScoreRepo,
  PostgresMatchStatsRepo,
} from '@game-portal/data';

import { TrendingScorer } from './trending/TrendingScorer.js';
import { StreakService } from './streaks/StreakService.js';

import { TrendingConsumer } from './consumers/TrendingConsumer.js';
import { PopularityConsumer } from './consumers/PopularityConsumer.js';
import { StreakConsumer } from './consumers/StreakConsumer.js';
import { HeadToHeadConsumer } from './consumers/HeadToHeadConsumer.js';
import { CircleStatsConsumer } from './consumers/CircleStatsConsumer.js';
import { PlatformScoreConsumer } from './consumers/PlatformScoreConsumer.js';

import { createAnalyticsQueue, createAnalyticsWorker } from './jobs/analyticsQueue.js';
import { STREAK_EXPIRY_JOB, streakExpiryHandler } from './jobs/StreakExpiryJob.js';
import {
  GRACE_TOKEN_REFILL_JOB,
  graceTokenRefillHandler,
  scheduleGraceTokenRefill,
} from './jobs/GraceTokenRefillJob.js';
import {
  PROCESSED_EVENTS_CLEANUP_JOB,
  processedEventsCleanupHandler,
  scheduleProcessedEventsCleanup,
} from './jobs/ProcessedEventsCleanupJob.js';

// TODO: ActivePlayerReconciliationJob — deferred until game-server defines
// instance heartbeats (instance:{id}:heartbeat) and instance-tagged
// active:players entries; it probably belongs in game-server itself.

export async function bootstrap(config) {
  // ── Connections ────────────────────────────────────────────────────────────
  const pool = createPool(config.DATABASE_URL);

  const redis = new Redis(config.REDIS_URL);
  redis.on('error', (err) => console.error('[Redis] connection error:', err.message));

  // BullMQ blocks on its connection and requires maxRetriesPerRequest: null,
  // so it gets its own client instead of sharing the one above.
  const bullConnection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  bullConnection.on('error', (err) => console.error('[Redis:bullmq] connection error:', err.message));

  // ── Repositories ───────────────────────────────────────────────────────────
  const popularityRepo    = new RedisGamePopularityRepo(redis);
  const streakRepo        = new PostgresStreakRepo(pool);
  const platformScoreRepo = new PostgresPlatformScoreRepo(pool, redis);
  const matchStatsRepo    = new PostgresMatchStatsRepo(pool);

  // ── Jobs (BullMQ) ──────────────────────────────────────────────────────────
  const queue = createAnalyticsQueue(bullConnection);
  const streakService = new StreakService({ pool, streakRepo, queue });

  const worker = createAnalyticsWorker(bullConnection, {
    [STREAK_EXPIRY_JOB]: streakExpiryHandler({ streakService }),
    [GRACE_TOKEN_REFILL_JOB]: graceTokenRefillHandler({ streakService }),
    [PROCESSED_EVENTS_CLEANUP_JOB]: processedEventsCleanupHandler({ pool }),
  });

  await scheduleGraceTokenRefill(queue);
  await scheduleProcessedEventsCleanup(queue);

  // ── Stream consumers ───────────────────────────────────────────────────────
  // Each class is its own consumer group, so each sees every message on its
  // stream. Running a second analytics-worker process splits each group's
  // messages between the two processes automatically.
  const consumers = [
    new TrendingConsumer({ redis, trendingScorer: new TrendingScorer() }),
    new PopularityConsumer({ redis, popularityRepo }),
    new StreakConsumer({ redis, pool, streakService }),
    new HeadToHeadConsumer({ redis, pool, matchStatsRepo }),
    new CircleStatsConsumer({ redis, pool, matchStatsRepo }),
    new PlatformScoreConsumer({ redis, pool, platformScoreRepo }),
  ];

  return { pool, redis, bullConnection, queue, worker, consumers };
}

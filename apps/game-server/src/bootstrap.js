// apps/game-server/src/bootstrap.js
// Builds the game-server's dependencies. Covers the event pipeline and the
// singleplayer REST side; rooms, matchmaking and the websocket server are
// wired in separately as they're built.
import Redis from 'ioredis';
import { createClient } from '@supabase/supabase-js';
import {
  createPool,
  SupabaseAuthAdapter,
  StreamPublisher,
  PostgresGameRepo,
  PostgresLeaderboardRepo,
  PostgresScoreSubmissionRepo,
} from '@game-portal/data';

import { GameEventEmitter } from './events/EventEmitter.js';
import { ScoreSubmissionHandler } from './singleplayer/ScoreSubmissionHandler.js';
import { SessionManager } from './singleplayer/SessionManager.js';

export async function bootstrap(config) {
  // ── Connections ────────────────────────────────────────────────────────────
  const pool = createPool(config.DATABASE_URL);

  const redis = new Redis(config.REDIS_URL);
  redis.on('error', (err) => console.error('[Redis] connection error:', err.message));

  const supabaseAdmin = createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY);
  const authAdapter = new SupabaseAuthAdapter(supabaseAdmin);

  // ── Repositories ───────────────────────────────────────────────────────────
  const gameRepo            = new PostgresGameRepo(pool, redis);
  const leaderboardRepo     = new PostgresLeaderboardRepo(pool, redis);
  const scoreSubmissionRepo = new PostgresScoreSubmissionRepo(pool);

  // ── Event pipeline (→ analytics-worker, anomaly-worker) ───────────────────
  const eventEmitter = new GameEventEmitter(new StreamPublisher(redis));

  // ── Singleplayer ───────────────────────────────────────────────────────────
  const scoreSubmissionHandler = new ScoreSubmissionHandler({
    scoreSubmissionRepo,
    leaderboardRepo,
    eventEmitter,
  });
  const sessionManager = new SessionManager({ redis, gameRepo, eventEmitter, scoreSubmissionHandler });

  return { pool, redis, authAdapter, eventEmitter, sessionManager };
}

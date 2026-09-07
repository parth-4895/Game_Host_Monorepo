// apps/api/src/bootStrap.js
import { SupabaseAuthAdapter } from '@game-portal/data';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import Redis from 'ioredis';

// Repos from packages/data
import { PostgresInviteRepo } from '@game-portal/data/postgres/PostgresInviteRepo.js';
import { PostgresCircleRepo } from '@game-portal/data/postgres/PostgresCircleRepo.js';
import { PostgresFriendGraphRepo } from '@game-portal/data/postgres/PostgresFriendGraphRepo.js';
import { PostgresUserRepo } from '@game-portal/data/postgres/PostgresUserRepo.js';
import { RedisRoomManager } from '@game-portal/data/redis/RedisRoomManager.js';

// Services
import { UserService } from './services/UserService.js';
import { EnergyService } from './services/EnergyService.js';
import { InviteService } from './services/InviteService.js';
import { CircleService } from './services/CircleService.js';

const { Pool } = pg;

export async function bootStrap(config) {
  // ── Supabase ───────────────────────────────────────────────────────────────
  const supabasePublic = createClient(
    config.SUPABASE_URL,
    config.SUPABASE_PUBLISHABLE_KEY,
  );

  // Service-role client for all trusted server-side operations.
  const supabaseAdmin = createClient(
    config.SUPABASE_URL,
    config.SUPABASE_SECRET_KEY,
  );

  const authAdaptor = new SupabaseAuthAdapter(supabaseAdmin);

  // ── Postgres pool ──────────────────────────────────────────────────────────
  const pool = new Pool({ connectionString: config.DATABASE_URL });

  // ── ioredis client ─────────────────────────────────────────────────────────
  const redis = new Redis(config.REDIS_URL, {
    // Prevent the process from hanging if Redis is unreachable during dev
    lazyConnect: true,
    maxRetriesPerRequest: 3,
  });

  redis.on('error', (err) => {
    console.error('[Redis] connection error:', err.message);
  });

  // ── Repositories ───────────────────────────────────────────────────────────
  const inviteRepo      = new PostgresInviteRepo(pool);
  const circleRepo      = new PostgresCircleRepo(pool, redis);
  const friendGraphRepo = new PostgresFriendGraphRepo(pool, redis);
  const userRepo        = new PostgresUserRepo(pool, redis);
  const roomStateRepo   = new RedisRoomManager(redis);

  // ── Services ───────────────────────────────────────────────────────────────
  const userService    = new UserService({ supabaseAdmin });
  const energyService  = new EnergyService({ supabaseAdmin });
  const inviteService  = new InviteService({
    inviteRepo,
    circleRepo,
    friendGraphRepo,
    roomStateRepo,
  });
  const circleService  = new CircleService({
    circleRepo,
    userRepo,
    userService,
  });

  // ── Return dep container ───────────────────────────────────────────────────
  return {
    authAdaptor,
    supabaseAdmin,
    supabasePublic,
    pool,
    redis,
    userService,
    energyService,
    inviteService,
    circleService,
  };
}

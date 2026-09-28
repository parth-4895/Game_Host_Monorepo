// apps/api/src/bootStrap.js
import { SupabaseAuthAdapter } from '@game-portal/data';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import Redis from 'ioredis';

// Repos from packages/data
import { PostgresInviteRepo } from '@game-portal/data/postgres/PostgresInviteRepo.js';
import { PostgresCircleRepo } from '@game-portal/data/postgres/PostgresCircleRepo.js';
import { PostgresFriendGraphRepo } from '@game-portal/data/postgres/PostgresFriendGraphRepo.js';
import { RedisRoomManager } from '@game-portal/data/redis/RedisRoomManager.js';
import { ReddisWsTokenVerifierRepo } from '@game-portal/data/redis/RedisWsTokenVerifierRepo.js';

// Services
import { UserService } from './services/UserService.js';
import { EnergyService } from './services/EnergyService.js';
import { InviteService } from './services/InviteService.js';
import { GameServerCommandClient } from './services/GameServerCommandClient.js';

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
  const roomStateRepo   = new RedisRoomManager(redis);
  const wsTicketRepo    = new ReddisWsTokenVerifierRepo(redis);

  // ── Services ───────────────────────────────────────────────────────────────
  const userService    = new UserService({ supabaseAdmin });
  const energyService  = new EnergyService({ supabaseAdmin });
  const inviteService  = new InviteService({
    inviteRepo,
    circleRepo,
    friendGraphRepo,
    roomStateRepo,
  });

  // ── Game-server commands (redis streams) ───────────────────────────────────
  // blocking reads of the reply stream need their own connection
  const commandReplyReader = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3 });
  commandReplyReader.on('error', (err) => {
    console.error('[Redis:command-replies] connection error:', err.message);
  });
  const gameCommands = new GameServerCommandClient({
    redis,
    reader: commandReplyReader,
    roomStateRepo,
  });
  gameCommands.start();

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
    gameCommands,
    roomStateRepo,
    wsTicketRepo,
  };
}

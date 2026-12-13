// apps/api/src/bootStrap.js
import {
  SupabaseAuthAdapter,
  StreamPublisher,
  GameEventEmitter,
  RedisMatchmakingQueue,
  PostgresPlatformScoreRepo,
  PostgresStreakRepo,
  PostgresScoreSubmissionRepo,
  PostgresAnomalyFlagRepo,
  PostgresAsyncGameStateRepo,
} from '@game-portal/data';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import Redis from 'ioredis';

// Repos from packages/data
import { PostgresInviteRepo } from '@game-portal/data/postgres/PostgresInviteRepo.js';
import { PostgresCircleRepo } from '@game-portal/data/postgres/PostgresCircleRepo.js';
import { PostgresFriendGraphRepo } from '@game-portal/data/postgres/PostgresFriendGraphRepo.js';
import { PostgresUserRepo } from '@game-portal/data/postgres/PostgresUserRepo.js';
import { RedisRoomManager } from '@game-portal/data/redis/RedisRoomManager.js';
import { PostgresGameRepo } from '@game-portal/data/postgres/PostgresGameRepo.js';
import { PostgresLeaderboardRepo } from '@game-portal/data/postgres/PostgresLeaderboardHistoryRepo.js';
import { RedisWsTokenVerifierRepo } from '@game-portal/data/redis/RedisWsTokenVerifierRepo.js';

// Services
import { UserService } from './services/UserService.js';
import { EnergyService } from './services/EnergyService.js';
import { InviteService } from './services/InviteService.js';
import { CircleService } from './services/CircleService.js';
import { GameService } from './services/GameService.js';
import { FriendService } from './services/FriendService.js';
import { LeaderBoardService } from './services/LeaderboardService.js';
import { PlatformScoreService } from './services/PlatformScoreService.js';
import { ScoreService } from './services/ScoreService.js';
import { AsyncGameService } from './services/AsyncGameService.js';
import { GameServerCommandClient } from './services/GameServerCommandClient.js';
import { SessionManager } from './services/SessionManager.js';
import { ScoreSubmissionHandler } from './services/ScoreSubmissionHandler.js';
import { MatchmakingService } from './services/MatchmakingService.js';
import { AsyncTurnSweeper } from './services/AsyncTurnSweeper.js';
import { PostgresReleaseRepository } from '@game-portal/data/releases/PostgresReleaseRepository.js';
import { ReleaseService } from '@game-portal/data/releases/ReleaseService.js';
import { createArtifactStorage } from '@game-portal/data/releases/storageConfig.js';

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
  const releaseConfig = {...process.env,...config};
  const releasesEnabled = config.NODE_ENV === 'PRODUCTION' || releaseConfig.RELEASES_ENABLED === 'true';
  const releaseService = releasesEnabled ? new ReleaseService({repo:new PostgresReleaseRepository(pool),
    storage:createArtifactStorage({...releaseConfig,ARTIFACT_STORAGE:releaseConfig.ARTIFACT_STORAGE??(config.NODE_ENV==='PRODUCTION'?'r2':'local')})}) : null;

  // ── ioredis client ─────────────────────────────────────────────────────────
  const redis = new Redis(config.REDIS_URL, {
    // Prevent the process from hanging if Redis is unreachable during dev
    lazyConnect: true,
    maxRetriesPerRequest: 3,
    family: 4, // Force IPv4 resolution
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
  const gameRepo        = new PostgresGameRepo(pool, redis, {publishedReleases:releasesEnabled});
  const leaderboardRepo = new PostgresLeaderboardRepo(pool, redis);
  const platformScoreRepo   = new PostgresPlatformScoreRepo(pool, redis);
  const streakRepo          = new PostgresStreakRepo(pool);
  const scoreSubmissionRepo = new PostgresScoreSubmissionRepo(pool);
  const anomalyFlagRepo     = new PostgresAnomalyFlagRepo(pool);
  const asyncGameRepo       = new PostgresAsyncGameStateRepo(pool);

  // Finished async matches go to the same match.completed stream the
  // game-server writes, so the analytics-worker scores them too.
  const publisher = new StreamPublisher(redis);
  const wsTicketRepo    = new RedisWsTokenVerifierRepo(redis);

  // ── Game-server commands (redis streams): rooms + async matches ────────────
  // blocking reads of the reply stream need their own connection
  const commandReplyReader = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3, family: 4 });
  commandReplyReader.on('error', (err) => {
    console.error('[Redis:command-replies] connection error:', err.message);
  });
  const gameCommands = new GameServerCommandClient({
    redis,
    reader: commandReplyReader,
    roomStateRepo,
  });
  gameCommands.start();

  // ── Services ───────────────────────────────────────────────────────────────
  const userService    = new UserService({ userRepo });
  const energyService  = new EnergyService({ userRepo });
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
  const gameService    = new GameService({ gameRepo });
  const friendService  = new FriendService({ friendGraphRepo, userService });
  const leaderboardService = new LeaderBoardService({
    leaderboardRepo,
    userService,
    gameService,
    friendService,
  });
  const platformScoreService = new PlatformScoreService({ platformScoreRepo, userRepo });
  const scoreService = new ScoreService({ streakRepo, scoreSubmissionRepo, anomalyFlagRepo, gameService });
  const asyncGameService = new AsyncGameService({
    releaseService,
    pool,
    asyncGameRepo,
    gameService,
    friendService,
    publisher,
    gameCommands, // the async game logic runs in the game-server
  });
  // async turn clocks (manifest asyncConfig): one api instance at a time sweeps idle matches
  const asyncTurnSweeper = new AsyncTurnSweeper({ redis, asyncGameService });
  asyncTurnSweeper.start();

  // Singleplayer runs: server-timed sessions, score submission, and the
  // session / score events for the analytics and anomaly workers.
  const gameEvents = new GameEventEmitter(publisher);
  const scoreSubmissionHandler = new ScoreSubmissionHandler({
    scoreSubmissionRepo,
    leaderboardRepo,
    eventEmitter: gameEvents,
  });
  const sessionManager = new SessionManager({
    releaseService,
    redis,
    gameRepo,
    eventEmitter: gameEvents,
    scoreSubmissionHandler,
  });

  // Public matchmaking: a queue per game, matched rooms created through gameCommands.
  const matchmakingService = new MatchmakingService({
    queue: new RedisMatchmakingQueue(redis),
    gameService,
    gameCommands,
    wsTicketRepo,
  });

  // ── Return dep container ───────────────────────────────────────────────────
  return {
    authAdaptor,
    releaseService,
    releaseInternalToken: releaseConfig.RELEASE_INTERNAL_TOKEN,
    supabaseAdmin,
    supabasePublic,
    pool,
    redis,
    userRepo,
    userService,
    energyService,
    inviteService,
    circleService,
    gameService,
    friendService,
    leaderboardService,
    platformScoreService,
    scoreService,
    asyncGameService,
    sessionManager,
    gameCommands,
    matchmakingService,
    asyncTurnSweeper,
    roomStateRepo,
    wsTicketRepo,
  };
}

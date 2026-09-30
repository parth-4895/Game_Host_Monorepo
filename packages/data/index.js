// packages/data/index.js
// Barrel for @game-portal/data. Deep imports (e.g.
// '@game-portal/data/postgres/PostgresUserRepo.js') keep working too.

// Connection helpers
export { createPool } from "./dbAcessScripts/postgresClient.js";

// Auth
export { AuthAdapter } from "./auth/AuthAdapter.js";
export { SupabaseAuthAdapter } from "./auth/SupabaseAuthAdapter.js";

// Interfaces
export { CircleRepository } from "./interfaces/CircleRepository.js";
export { FriendGraphRepository } from "./interfaces/FriendGraphRepository.js";
export { GamePopularityRepository } from "./interfaces/GamePopularityRepository.js";
export { GameRepository } from "./interfaces/GameRepository.js";
export { LeaderboardRepository } from "./interfaces/LeaderboardRepository.js";
export { UserRepository } from "./interfaces/UserRepository.js";
export { StreakRepository } from "./interfaces/StreakRepository.js";
export { PlatformScoreRepository } from "./interfaces/PlatformScoreRepository.js";
export { AnomalyFlagRepository } from "./interfaces/AnomalyFlagRepository.js";
export { ScoreSubmissionRepository } from "./interfaces/ScoreSubmissionRepository.js";
export { MatchStatsRepository } from "./interfaces/MatchStatsRepository.js";
export { AsyncGameStateRepository } from "./interfaces/AsyncGameStateRepository.js";

// Postgres repos
export { PostgresCircleRepo } from "./postgres/PostgresCircleRepo.js";
export { PostgresFriendGraphRepo } from "./postgres/PostgresFriendGraphRepo.js";
export { PostgresGameRepo } from "./postgres/PostgresGameRepo.js";
export {
  PostgresInviteRepo,
  RepoNotFoundError,
  RepoForbiddenError,
  RepoBusinessRuleError,
} from "./postgres/PostgresInviteRepo.js";
export { PostgresLeaderboardRepo } from "./postgres/PostgresLeaderboardHistoryRepo.js";
export {
  PostgresUserRepo,
  UserRepoNotFoundError,
  UserRepoConflictError,
} from "./postgres/PostgresUserRepo.js";
export { PostgresStreakRepo } from "./postgres/PostgresStreakRepo.js";
export { PostgresPlatformScoreRepo } from "./postgres/PostgresPlatformScoreRepo.js";
export { PostgresAnomalyFlagRepo } from "./postgres/PostgresAnomalyFlagRepo.js";
export { PostgresScoreSubmissionRepo } from "./postgres/PostgresScoreSubmissionRepo.js";
export { PostgresMatchStatsRepo } from "./postgres/PostgresMatchStatsRepo.js";
export { PostgresAsyncGameStateRepo } from "./postgres/PostgresAsyncGameStateRepo.js";

// Redis repos
export {
  RedisGamePopularityRepo,
  trendingKey,
  dayStamp,
  TRENDING_BUCKET_TTL_SEC,
} from "./redis/RedisGamePopularityRepo.js";
export { RedisGameStateRepo } from "./redis/RedisGameStateRepo.js";
export { RedisRecconectToken } from "./redis/RedisRecconectToken.js";
export { RedisRoomManager } from "./redis/RedisRoomManager.js";
export { RedisWsTokenVerifierRepo } from "./redis/RedisWsTokenVerifierRepo.js";
export { RedisMatchmakingQueue } from "./redis/RedisMatchmakingQueue.js";

// Redis Streams (event pipeline between game-server and the workers)
export { Streams, SessionEventType, deadLetterStream } from "./streams/StreamNames.js";
export { StreamPublisher } from "./streams/StreamPublisher.js";
export { GameEventEmitter } from "./streams/GameEventEmitter.js";
export { StreamConsumer } from "./streams/StreamConsumer.js";
export { runOnceRedis, runOncePostgres, pruneProcessedEvents } from "./streams/idempotency.js";
export { runStreamWorker } from "./streams/runStreamWorker.js";

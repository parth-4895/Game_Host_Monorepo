import { randomUUID } from "node:crypto";
import { MemoryAsyncGameStateRepo } from "@game-portal/data/memory/MemoryAsyncGameStateRepo.js";
import { GameEventEmitter } from "@game-portal/data/streams/GameEventEmitter.js";
import { GameLoader } from "../../../../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../../../../apps/game-server/src/plugins/PluginValidator.js";
import { AsyncMoveProcessor } from "../../../../apps/game-server/src/async/AsyncMoveProcessor.js";
import { AsyncCommandHandler } from "../../../../apps/game-server/src/async/AsyncCommandHandler.js";
import { AsyncGameService } from "../../../../apps/api/src/services/AsyncGameService.js";
import { SessionManager } from "../../../../apps/api/src/services/SessionManager.js";
import { ScoreSubmissionHandler } from "../../../../apps/api/src/services/ScoreSubmissionHandler.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";
import { MemoryDevRedis } from "./MemoryDevRedis.js";
import { FAKE_USERS } from "./fakeUsers.js";

// Local adapters around production services: no Postgres, Redis, credentials or outbound IO.
export function createLocalGameServices({
  catalogUtils,
  gamesDir = null,
  now = () => Date.now(),
  publisher = null,
  gameCommands = null,
  asyncGameRepo = null,
  scoreSubmissionRepo = null,
  leaderboardRepo = null,
  redis = null,
}) {
  const localRedis = redis ?? new MemoryDevRedis({ now });
  const streamPublisher = publisher ?? new ObservableStreamPublisher();
  const resolvedAsyncRepo = asyncGameRepo ?? new MemoryAsyncGameStateRepo({ now });

  let resolvedGameCommands = gameCommands;
  if (!resolvedGameCommands && gamesDir) {
    const loader = new GameLoader(catalogUtils, gamesDir, new PluginValidator());
    const handler = new AsyncCommandHandler({ processor: new AsyncMoveProcessor({ gameLoader: loader }) });
    resolvedGameCommands = {
      send: async (command) => {
        try {
          return { ok: true, data: await handler.run(command) };
        } catch (err) {
          return { ok: false, error: { code: err.code ?? "E9001", reason: err.message } };
        }
      },
    };
  }

  const getGameDetail = async (id) => {
    const game = await catalogUtils.getGame(id);
    const m = game.versions[game.latestVersion].manifest;
    return {
      game_id: id,
      game_name: m.displayName,
      is_enabled: true,
      game_type: m.executionModel === "async" ? "async" : m.executionModel === "singleplayer" ? "singleplayer" : "multiplayer",
      min_players: m.playerConfig.minPlayers,
      max_players: m.playerConfig.maxPlayers,
      leaderboard_type: m.leaderboardTypes[0],
    };
  };

  const asyncGameService = new AsyncGameService({
    pool: resolvedAsyncRepo.pool,
    asyncGameRepo: resolvedAsyncRepo,
    gameService: { getGameDetail },
    publisher: streamPublisher,
    friendService: { getFriendList: async (userId) => FAKE_USERS.filter((u) => u.id !== userId).map((u) => u.id) },
    gameCommands: resolvedGameCommands ?? {
      send: async () => ({ ok: false, error: { code: "E9001", reason: "No async worker configured" } }),
    },
  });

  const eventEmitter = new GameEventEmitter(streamPublisher);
  const scores = new Map();
  const submissions = [];
  const resolvedScoreRepo = scoreSubmissionRepo ?? {
    create: async (submission) => {
      const row = { ...structuredClone(submission), id: randomUUID(), submittedAt: new Date(now()).toISOString() };
      submissions.push(row);
      return row;
    },
  };
  const resolvedLeaderboardRepo = leaderboardRepo ?? {
    submitEntry: async (userId, gameId, type, value) => {
      const key = `${userId}:${gameId}:${type}`;
      const previous = scores.get(key);
      const improved = previous === undefined || (type === "time" ? value < previous : value > previous);
      if (improved) scores.set(key, value);
      return { storedScore: scores.get(key), improved };
    },
  };

  const sessionManager = new SessionManager({
    redis: localRedis,
    gameRepo: { getGameDetail },
    eventEmitter,
    scoreSubmissionHandler: new ScoreSubmissionHandler({
      eventEmitter,
      scoreSubmissionRepo: resolvedScoreRepo,
      leaderboardRepo: resolvedLeaderboardRepo,
    }),
    now,
  });

  return {
    redis: localRedis,
    publisher: streamPublisher,
    asyncGameRepo: resolvedAsyncRepo,
    asyncGameService,
    sessionManager,
    submissions,
  };
}

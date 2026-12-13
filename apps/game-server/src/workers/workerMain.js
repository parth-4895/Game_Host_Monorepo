// entry point of a game worker process, started by pm2 (see ecosystem.config.cjs)
import { env } from "@game-portal/config";
import { createRedisClient } from "@game-portal/data/dbAcessScripts/redisClient.js";
import { RedisGameStateRepo } from "@game-portal/data/redis/RedisGameStateRepo.js";
import { GameCommandStreams } from "@game-portal/data/redis/gameCommandStreams.js";
import { StreamPublisher } from "@game-portal/data/streams/StreamPublisher.js";
import { Streams } from "@game-portal/data/streams/StreamNames.js";
import { AsyncCommandHandler } from "../async/AsyncCommandHandler.js";
import { AsyncMoveProcessor } from "../async/AsyncMoveProcessor.js";
import { StreamCommandConsumer } from "../commands/StreamCommandConsumer.js";
import { BusClient } from "../bus/BusClient.js";
import { channels } from "../bus/channels.js";
import { CatalogUtils, GAMES_DIR, loadCatalog } from "../gameCatalogScripts/catalogUtils.js";
import { GameLoader } from "../plugins/GameLoader.js";
import { PluginValidator } from "../plugins/PluginValidator.js";
import { GameWorker } from "./GameWorker.js";
import { createWorker } from "./createWorker.js";
import { releaseWorkerDeps } from "../plugins/releaseWorkerDeps.js";
import { SandboxContextBudget, DEFAULT_MAX_SANDBOX_CONTEXTS } from "../plugins/SandboxContextBudget.js";
import { ReleaseCatalog } from "../gameCatalogScripts/ReleaseCatalog.js";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger, initLogging } from "@game-portal/observability";

const WORKER_ID = process.env.WORKER_ID;
const MACHINE_ID = process.env.MACHINE_ID ?? "local";
const BUS_REDIS_URL = env.BUS_REDIS_URL ?? env.REDIS_URL;

initLogging({ service: `game-worker:${WORKER_ID ?? "?"}` });
const log = getLogger("worker");

// startup errors: the code is logged (description with debug), then exit so pm2 can restart
function startupFailed(err) {
  log.fail(err, "worker could not start", {}, "fatal");
  process.exit(1);
}

if (!WORKER_ID) {
  startupFailed(new AppError(Errors.WORKER_ID_MISSING));
}

let pub, sub, data, asyncReader, gameLoader, sandboxContextBudget;
const releaseDeps = releaseWorkerDeps();
try {
  sandboxContextBudget = new SandboxContextBudget(Number(process.env.SANDBOX_MAX_CONTEXTS ?? DEFAULT_MAX_SANDBOX_CONTEXTS));
  pub = createRedisClient(BUS_REDIS_URL, `${WORKER_ID}:pub`);
  sub = createRedisClient(BUS_REDIS_URL, `${WORKER_ID}:sub`);
  // room snapshots live in the shared redis
  data = createRedisClient(env.REDIS_URL, `${WORKER_ID}:data`);
  // blocking reads of the async command stream need their own connection
  asyncReader = createRedisClient(env.REDIS_URL, `${WORKER_ID}:async-reader`);
  gameLoader = new GameLoader(releaseDeps.releaseClient ? new ReleaseCatalog(releaseDeps.releaseClient) : new CatalogUtils(loadCatalog()), GAMES_DIR, new PluginValidator(), {
    ...releaseDeps, sandboxContextBudget,
  });
} catch (err) {
  startupFailed(err);
}
const bus = new BusClient({
  pub,
  sub,
  inChannel: channels.workerIn(MACHINE_ID, WORKER_ID),
  source: WORKER_ID,
});
const finishedPublisher = new StreamPublisher(data, { maxLen: 10_000 });

// async (turn-by-turn) matches: the api sends each command with the match (it keeps them in
// postgres), any worker of any machine runs the game's logic and answers
const asyncCommands = new StreamCommandConsumer({
  redis: data,
  reader: asyncReader,
  machineId: MACHINE_ID,
  consumerName: `${MACHINE_ID}:${WORKER_ID}`,
  streams: [GameCommandStreams.async],
  group: GameCommandStreams.asyncConsumerGroup,
  claimStream: GameCommandStreams.async,
  commandHandler: new AsyncCommandHandler({ processor: new AsyncMoveProcessor({ gameLoader }) }),
});

const workerInstance = createWorker({
  machineId: MACHINE_ID,
  workerId: WORKER_ID,
  bus,
  gameStateRepo: new RedisGameStateRepo(data),
  publisher: finishedPublisher,
  ...releaseDeps,
  isolatedPluginsEnabled: process.env.ENABLE_ISOLATED_PLUGINS === "true",
  sandboxContextBudget,
  catalogUtils: releaseDeps.releaseClient ? new ReleaseCatalog(releaseDeps.releaseClient) : new CatalogUtils(loadCatalog()),
  gamesDir: GAMES_DIR,
  asyncCommands,
});

async function shutdown(signal) {
  log.info({ signal }, "shutting down");
  try {
    await workerInstance.stop();
  } finally {
    pub.disconnect();
    sub.disconnect();
    data.disconnect();
    process.exit(0);
  }
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

await workerInstance.start().catch(startupFailed);


// entry point of a game worker process, started by pm2 (see ecosystem.config.cjs)
import { env } from "@game-portal/config";
import { createRedisClient } from "@game-portal/data/dbAcessScripts/redisClient.js";
import { RedisGameStateRepo } from "@game-portal/data/redis/RedisGameStateRepo.js";
import { BusClient } from "../bus/BusClient.js";
import { channels } from "../bus/channels.js";
import { CatalogUtils, GAMES_DIR, loadCatalog } from "../gameCatalogScripts/catalogUtils.js";
import { GameLoader } from "../plugins/GameLoader.js";
import { PluginValidator } from "../plugins/PluginValidator.js";
import { GameWorker } from "./GameWorker.js";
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

let pub, sub, data, gameLoader;
try {
  pub = createRedisClient(BUS_REDIS_URL, `${WORKER_ID}:pub`);
  sub = createRedisClient(BUS_REDIS_URL, `${WORKER_ID}:sub`);
  // room snapshots live in the shared redis
  data = createRedisClient(env.REDIS_URL, `${WORKER_ID}:data`);
  gameLoader = new GameLoader(new CatalogUtils(loadCatalog()), GAMES_DIR, new PluginValidator());
} catch (err) {
  startupFailed(err);
}
const bus = new BusClient({
  pub,
  sub,
  inChannel: channels.workerIn(MACHINE_ID, WORKER_ID),
  source: WORKER_ID,
});
const worker = new GameWorker({
  bus,
  workerId: WORKER_ID,
  mainChannel: channels.mainIn(MACHINE_ID),
  gameLoader,
  snapshotRepo: new RedisGameStateRepo(data),
});

async function shutdown(signal) {
  log.info({ signal }, "shutting down");
  try {
    await worker.stop();
  } finally {
    pub.disconnect();
    sub.disconnect();
    data.disconnect();
    process.exit(0);
  }
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

await worker.start().catch(startupFailed);

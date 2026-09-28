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

const WORKER_ID = process.env.WORKER_ID;
const MACHINE_ID = process.env.MACHINE_ID ?? "local";
const BUS_REDIS_URL = env.BUS_REDIS_URL ?? env.REDIS_URL;

if (!WORKER_ID) {
  console.error("[workerMain]: WORKER_ID env is required");
  process.exit(1);
}

const pub = createRedisClient(BUS_REDIS_URL, `${WORKER_ID}:pub`);
const sub = createRedisClient(BUS_REDIS_URL, `${WORKER_ID}:sub`);
// room snapshots live in the shared redis
const data = createRedisClient(env.REDIS_URL, `${WORKER_ID}:data`);

const gameLoader = new GameLoader(
  new CatalogUtils(loadCatalog()),
  GAMES_DIR,
  new PluginValidator(),
);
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
  console.log(`[workerMain]: ${WORKER_ID} received ${signal}, shutting down`);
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

await worker.start();

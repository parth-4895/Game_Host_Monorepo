// Disposable isolated-plugin worker for the container restart acceptance test.
import fs from "node:fs/promises";
import path from "node:path";
import { createRedisClient } from "../packages/data/dbAcessScripts/redisClient.js";
import { RedisGameStateRepo } from "../packages/data/redis/RedisGameStateRepo.js";
import { BusClient } from "../apps/game-server/src/bus/BusClient.js";
import { channels } from "../apps/game-server/src/bus/channels.js";
import { GameLoader } from "../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../apps/game-server/src/plugins/PluginValidator.js";
import { SandboxContextBudget } from "../apps/game-server/src/plugins/SandboxContextBudget.js";
import { GameWorker } from "../apps/game-server/src/workers/GameWorker.js";

const redisUrl = process.env.PHASE2_REDIS_URL;
if (!redisUrl) throw new Error("PHASE2_REDIS_URL is required");
const workerId = process.env.WORKER_ID ?? "phase2-worker";
const machineId = process.env.MACHINE_ID ?? "phase2-test";
const sandboxContextBudget = new SandboxContextBudget(4);
const catalog = {
  getGame: async () => ({
    trustLevel: "sandboxed",
    latestVersion: "1.0.0",
    versions: { "1.0.0": { manifest: {
      gameId: "phase2-container-test",
      executionModel: "sync_state",
      playerConfig: { minPlayers: 2, maxPlayers: 2 },
    }, serverEntry: "server/index.js" } },
  }),
};
const pluginDir = "/tmp/phase2-container-plugin";
await fs.mkdir(path.join(pluginDir, "server"), { recursive: true });
await fs.writeFile(path.join(pluginDir, "server/context.js"), `var ConsoleGame = (() => ({
  actionSchema: { safeParse(payload) { return { success: true, data: payload }; } },
  default: class {
    getExecutionModel() { return 'sync_state'; }
    getInitialState(playerIds) { return { count: 0, playerIds }; }
    applyAction(state, action) { return { newState: { ...state, count: state.count + action.payload.amount }, events: [] }; }
    getPlayerView(state) { return state; }
    checkWinCondition() { return { ended: false }; }
  }
}))();`);

const pub = createRedisClient(redisUrl, `${workerId}:pub`);
const sub = createRedisClient(redisUrl, `${workerId}:sub`);
const data = createRedisClient(redisUrl, `${workerId}:data`);
const bus = new BusClient({ pub, sub, inChannel: channels.workerIn(machineId, workerId), source: workerId });
const worker = new GameWorker({
  bus,
  workerId,
  mainChannel: channels.mainIn(machineId),
  gameLoader: new GameLoader(catalog, pluginDir, new PluginValidator(), {
    isolatedPluginsEnabled: true,
    sandboxContextBudget,
  }),
  snapshotRepo: new RedisGameStateRepo(data),
  heartbeatMs: 100,
});

async function shutdown() {
  try { await worker.stop(); }
  finally {
    pub.disconnect();
    sub.disconnect();
    data.disconnect();
    process.exit(0);
  }
}
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
await worker.start();
const crashOnceKey = process.env.PHASE2_CRASH_ONCE_KEY;
if (crashOnceKey) {
  let crashScheduled = false;
  const poll = setInterval(async () => {
    if (crashScheduled || await data.get(crashOnceKey) !== "1") return;
    crashScheduled = true;
    clearInterval(poll);
    await data.del(crashOnceKey);
    const delayMs = Number(process.env.PHASE2_CRASH_DELAY_MS ?? 100);
    setTimeout(() => process.kill(process.pid, "SIGKILL"), delayMs).unref();
  }, 100);
  poll.unref();
}

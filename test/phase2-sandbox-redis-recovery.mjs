import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRedisClient } from "../packages/data/dbAcessScripts/redisClient.js";
import { RedisGameStateRepo } from "../packages/data/redis/RedisGameStateRepo.js";
import { GameLoader } from "../apps/game-server/src/plugins/GameLoader.js";
import { SandboxContextBudget } from "../apps/game-server/src/plugins/SandboxContextBudget.js";
import { PluginValidator } from "../apps/game-server/src/plugins/PluginValidator.js";
import { GameWorker } from "../apps/game-server/src/workers/GameWorker.js";
import { BusKind } from "../apps/game-server/src/bus/busSchema.js";

const redisUrl = process.env.SANDBOX_TEST_REDIS_URL;
if (!redisUrl) throw new Error("Set SANDBOX_TEST_REDIS_URL to a disposable local Redis instance");

const root = await fs.mkdtemp(path.join(os.tmpdir(), "sandbox-redis-recovery-"));
const gameId = "sandbox-redis-recovery-test";
const roomId = `sandbox-test-${randomUUID()}`;
const contextSource = `var ConsoleGame = (() => ({
  actionSchema: { safeParse(payload) { return { success: true, data: payload }; } },
  default: class {
    getExecutionModel() { return 'sync_state'; }
    getInitialState(playerIds) { return { count: 0, playerIds }; }
    applyAction(state) { return { newState: { ...state, count: state.count + 1 }, events: [] }; }
    getPlayerView(state) { return state; }
    checkWinCondition() { return { ended: false }; }
  }
}))();`;

let redis;
let firstWorker;
let recoveredWorker;
let snapshots;
try {
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "server/context.js"), contextSource);
  const manifest = { gameId, executionModel: "sync_state", playerConfig: { minPlayers: 2, maxPlayers: 2 } };
  const catalog = { getGame: async () => ({ trustLevel: "sandboxed", latestVersion: "1.0.0", versions: {
    "1.0.0": { manifest, serverEntry: "server/index.js" },
  } }) };
  const budget = new SandboxContextBudget(1);
  const loader = new GameLoader(catalog, root, new PluginValidator(), { isolatedPluginsEnabled: true, sandboxContextBudget: budget });
  redis = createRedisClient(redisUrl, "sandbox-recovery-test");
  await redis.ping();
  snapshots = new RedisGameStateRepo(redis);

  const startWorker = async () => {
    const handlers = new Map();
    const bus = {
      on: (kind, handler) => handlers.set(kind, handler),
      start: async () => {}, stop: async () => {}, publish: async () => {},
    };
    const worker = new GameWorker({ bus, workerId: "sandbox-test-worker", mainChannel: "main", gameLoader: loader, snapshotRepo: snapshots });
    await worker.start();
    return { worker, handlers };
  };
  const assign = (handlers, restore = false) => handlers.get(BusKind.ASSIGN_ROOM)({ roomId, payload: {
    gameId, playerIds: ["player-a", "player-b"], restore,
  } });

  firstWorker = await startWorker();
  await assign(firstWorker.handlers);
  await firstWorker.handlers.get(BusKind.ACTION)({ roomId, userId: "player-a", payload: {
    actionId: "move-1", sequence: 1, payload: { move: true },
  } });
  await new Promise(resolve => setTimeout(resolve, 30));
  const saved = JSON.parse(await snapshots.getGameState(roomId));
  assert.equal(saved.state.count, 1, "the active state was stored in Redis");
  await firstWorker.worker.stop();
  assert.deepEqual(budget.snapshot(), { active: 0, maxContexts: 1 }, "stopping the worker releases its isolate");
  firstWorker = null;

  recoveredWorker = await startWorker();
  await assign(recoveredWorker.handlers, true);
  assert.equal(recoveredWorker.worker.rooms.get(roomId).state.count, 1, "the restarted worker restored the Redis snapshot");
  assert.deepEqual(budget.snapshot(), { active: 1, maxContexts: 1 }, "restore reacquired the sandbox slot");
  console.log("PASS: isolated room state survived worker restart through Redis; sandbox capacity was reacquired");
} finally {
  await firstWorker?.worker.stop().catch(() => {});
  await recoveredWorker?.worker.stop().catch(() => {});
  if (snapshots) await snapshots.clearGameState(roomId).catch(() => {});
  if (redis) await redis.quit().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}

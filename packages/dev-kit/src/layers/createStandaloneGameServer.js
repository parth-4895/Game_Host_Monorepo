import { AppError, Errors } from "@game-portal/errors";
import { createDelayController } from "../middleware/delayControl.js";
import { startGameServerLayer } from "./startGameServerLayer.js";
import { startWorkerLayer } from "./startWorkerLayer.js";
import { startLayer } from "./startLayer.js";

/**
 * Convenience "Game Server + Authoritative Worker" server entrypoint (`@game-portal/dev-kit/server`).
 * Exposes `/ws` for game clients and `/bridge/v1/*` (or Redis Streams) for any external API server.
 */
export async function createStandaloneGameServer({
  gameDir = ".",
  manifestPath = null,
  store = "memory",
  redisUrl = null,
  busRedisUrl = null,
  port = 4310,
  autoPort = false,
  bind = null,
  lan = false,
  publicWsUrl = null,
  machineId = null,
  workerId = "worker-0",
  wsAuthSecret = null,
  enableBridge = true,
  bridgeToken = null,
  dbAdapter = null,
  delayMs = 0,
  watchFiles = true,
} = {}) {
  if (!["memory", "redis"].includes(store)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "store", value: store });
  }
  if ((lan || bind === "0.0.0.0") && store === "memory") {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "store",
      reason: "Running standalone game-server/worker across LAN or 0.0.0.0 requires --store redis",
    });
  }

  const delayController = createDelayController({ delayMs });
  let currentManifest = null;

  const gs = await startGameServerLayer({
    gameDir,
    manifestPath,
    store,
    redisUrl,
    busRedisUrl,
    port,
    autoPort,
    bind,
    lan,
    publicWsUrl,
    machineId,
    workerId,
    wsAuthSecret,
    enableBridge,
    bridgeToken,
    delayController,
  });

  let worker = null;
  try {
    worker = await startWorkerLayer({
      gameDir,
      store,
      redisUrl,
      busRedisUrl,
      machineId: gs.machineId,
      workerId,
      bus: gs.workerBus,
      publisher: gs.publisher,
      dbAdapter,
      commandStream: gs.commandStream,
      watchFiles,
      onReload: (nextManifest) => {
        currentManifest = nextManifest;
      },
    });
    currentManifest = worker.manifest;
  } catch (err) {
    await gs.stop().catch(() => {});
    throw err;
  }

  return {
    role: "server",
    store,
    machineId: gs.machineId,
    workerId: worker.workerId,
    port: gs.port,
    wsUrl: gs.wsUrl,
    bridgeUrl: gs.bridgeUrl,
    get manifest() {
      return currentManifest ?? worker.manifest;
    },
    gameServer: gs.gameServer,
    worker: worker.worker,
    publisher: gs.publisher,
    commandStream: gs.commandStream,
    delayController,
    health: () => gs.gameServer.health(),
    reload: () => worker.reload(),
    async stop() {
      await worker.stop().catch(() => {});
      await gs.stop().catch(() => {});
    },
  };
}

export { startLayer, startGameServerLayer, startWorkerLayer };

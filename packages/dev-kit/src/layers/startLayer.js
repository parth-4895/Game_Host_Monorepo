import os from "node:os";
import { AppError, Errors } from "@game-portal/errors";
import { createMemoryBus } from "../../../../apps/game-server/src/bus/MemoryBus.js";
import { MemoryRoomStore } from "@game-portal/data/memory/MemoryRoomStore.js";
import { MemoryWsTickets } from "@game-portal/data/memory/MemoryWsTickets.js";
import { MemoryReconnectTokens } from "@game-portal/data/memory/MemoryReconnectTokens.js";
import { MemoryGameStateRepo } from "@game-portal/data/memory/MemoryGameStateRepo.js";
import { MemoryCommandStream } from "../stores/MemoryCommandStream.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";
import { startApiLayer } from "./startApiLayer.js";
import { startGameServerLayer } from "./startGameServerLayer.js";
import { startWorkerLayer } from "./startWorkerLayer.js";
import { readManifestInput, createCatalogFromManifest } from "./manifestCatalog.js";

/**
 * Unified layer entrypoint (`all`, `api`, `game-server`, `worker`).
 * Multi-machine execution (`bind: 0.0.0.0` / separate remote nodes) enforces `store: "redis"`.
 */
export async function startLayer(role, options = {}) {
  process.env.CONFIG_ENV_FILE ??= "none";
  const store = options.store ?? "memory";

  if (role !== "all" && role !== "dev") {
    if ((options.lan || options.bind === "0.0.0.0") && store === "memory" && (role === "game-server" || role === "worker")) {
      throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
        field: "store",
        reason: "Running independent game-server/worker across machines requires --store redis",
      });
    }
    if (role === "api") return startApiLayer(options);
    if (role === "game-server") return startGameServerLayer(options);
    if (role === "worker") return startWorkerLayer(options);
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "role", value: role });
  }

  const topology = options.topology ?? "single";
  if (!["single", "split"].includes(topology)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "topology", value: topology });
  }

  const gameDir = options.gameDir ?? ".";
  const { manifest } = await readManifestInput(options.manifestPath ?? gameDir);
  const catalogUtils = createCatalogFromManifest(manifest, "server/index.js");
  const machineId = options.machineId ?? (store === "redis" ? `${os.hostname()}-${process.pid}` : "devkit");
  const workerId = options.workerId ?? "worker-0";
  const avoidPorts = new Set();

  const publisher = store === "memory" ? new ObservableStreamPublisher() : null;
  const bus = store === "memory" ? createMemoryBus({ machineId, workerId }) : null;
  const roomStore = store === "memory" ? new MemoryRoomStore() : null;
  const wsTickets = store === "memory" ? new MemoryWsTickets() : null;
  const reconnectTokens = store === "memory" ? new MemoryReconnectTokens() : null;
  const gameStateRepo = store === "memory" ? new MemoryGameStateRepo() : null;
  const commandStream = store === "memory" ? new MemoryCommandStream({ roomStore }) : null;

  const isSplitMemory = topology === "split" && store === "memory";

  let gsLayer = null;
  let workerLayer = null;
  let apiLayer = null;

  try {
    if (manifest.executionModel === "sync_state") {
      gsLayer = await startGameServerLayer({
        ...options,
        catalogUtils,
        store,
        machineId,
        port: options.wsPort ?? (options.port === "auto" ? "auto" : (options.port ?? 4300) + 10),
        autoPort: options.autoPort ?? options.port === "auto",
        bus: bus?.main,
        roomStore,
        wsTickets,
        reconnectTokens,
        publisher,
        commandStream,
        enableBridge: isSplitMemory,
        avoidPorts,
      });
      avoidPorts.add(gsLayer.port);
    }

    if (manifest.executionModel !== "singleplayer") {
      workerLayer = await startWorkerLayer({
        ...options,
        gameDir,
        store,
        machineId,
        workerId,
        bus: bus?.worker,
        gameStateRepo,
        publisher,
        commandStream,
      });
    }

    const useHttpBridge = isSplitMemory && Boolean(gsLayer);
    apiLayer = await startApiLayer({
      ...options,
      catalogUtils,
      store: useHttpBridge ? "http" : store,
      bridgeUrl: useHttpBridge ? gsLayer?.bridgeUrl : options.bridgeUrl,
      commandStream,
      roomStore,
      wsTickets,
      publisher,
      port: options.apiPort ?? options.port ?? 4300,
      autoPort: options.autoPort ?? options.port === "auto",
      avoidPorts,
    });

    return {
      role: "all",
      topology,
      store,
      machineId,
      apiUrl: apiLayer.apiUrl,
      wsUrl: gsLayer?.wsUrl ?? null,
      api: apiLayer,
      gameServer: gsLayer,
      worker: workerLayer,
      publisher,
      async stop() {
        await apiLayer?.stop().catch(() => {});
        await workerLayer?.stop().catch(() => {});
        await gsLayer?.stop().catch(() => {});
      },
    };
  } catch (err) {
    await apiLayer?.stop().catch(() => {});
    await workerLayer?.stop().catch(() => {});
    await gsLayer?.stop().catch(() => {});
    throw err;
  }
}

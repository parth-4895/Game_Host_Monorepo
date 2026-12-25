import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { AppError, Errors } from "@game-portal/errors";
import { createMemoryBus } from "../../../../apps/game-server/src/bus/MemoryBus.js";
import { MemoryRoomStore } from "@game-portal/data/memory/MemoryRoomStore.js";
import { MemoryWsTickets } from "@game-portal/data/memory/MemoryWsTickets.js";
import { MemoryReconnectTokens } from "@game-portal/data/memory/MemoryReconnectTokens.js";
import { MemoryGameStateRepo } from "@game-portal/data/memory/MemoryGameStateRepo.js";
import { MemoryCommandStream } from "../stores/MemoryCommandStream.js";
import { ObservableStreamPublisher } from "../stores/ObservableStreamPublisher.js";
import { buildDbBackedRepos, loadDbAdapter } from "../stores/dbAdapter.js";
import { createDelayController } from "../middleware/delayControl.js";
import { resolveBindAndPublicHost, resolvePort } from "../network/ports.js";
import { startApiLayer } from "./startApiLayer.js";
import { startGameServerLayer } from "./startGameServerLayer.js";
import { startWorkerLayer } from "./startWorkerLayer.js";
import { createStandaloneGameServer } from "./createStandaloneGameServer.js";
import {
  createDashboardHandlers,
  startDashboardLayer,
} from "./startDashboardLayer.js";
import {
  readManifestInput,
  createCatalogFromManifest,
} from "./manifestCatalog.js";

/**
 * Unified layer entrypoint (`all`, `api`, `game-server`, `worker`, `dashboard`).
 * Multi-machine execution (`bind: 0.0.0.0` / separate remote nodes) enforces `store: "redis"`.
 */
export async function startLayer(role, options = {}) {
  process.env.CONFIG_ENV_FILE ??= "none";
  const store = options.store ?? "memory";

  if (role !== "all" && role !== "dev") {
    if (
      (options.lan || options.bind === "0.0.0.0") &&
      store === "memory" &&
      (role === "game-server" || role === "worker")
    ) {
      throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
        field: "store",
        reason:
          "Running independent game-server/worker across machines requires --store redis",
      });
    }
    if (role === "api") return startApiLayer(options);
    if (role === "server") return createStandaloneGameServer(options);
    if (role === "game-server") return startGameServerLayer(options);
    if (role === "worker") return startWorkerLayer(options);
    if (role === "dashboard") return startDashboardLayer(options);
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "role",
      value: role,
    });
  }

  const topology = options.topology ?? "single";
  if (!["single", "split"].includes(topology)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, {
      field: "topology",
      value: topology,
    });
  }

  const gameDir = options.gameDir ?? ".";
  const { manifest, gameDir: resolvedGameDir } = await readManifestInput(
    options.manifestPath ?? gameDir,
  );
  const catalogUtils = createCatalogFromManifest(manifest, "server/index.js");
  const machineId =
    options.machineId ??
    (store === "redis" ? `${os.hostname()}-${process.pid}` : "devkit");
  const workerId = options.workerId ?? "worker-0";
  const avoidPorts = new Set();

  const delayController = createDelayController({
    delayMs: options.delayMs ?? 0,
  });
  const loadedAdapter =
    typeof options.dbAdapter === "string"
      ? await loadDbAdapter(options.dbAdapter)
      : (options.dbAdapter ?? null);
  const dbRepos = loadedAdapter ? buildDbBackedRepos(loadedAdapter) : {};

  const publisher = store === "memory" ? new ObservableStreamPublisher() : null;
  const bus = store === "memory" ? createMemoryBus({ machineId, workerId }) : null;
  const roomStore = dbRepos.roomStore ?? (store === "memory" ? new MemoryRoomStore() : null);
  const wsTickets = store === "memory" ? new MemoryWsTickets() : null;
  const reconnectTokens = store === "memory" ? new MemoryReconnectTokens() : null;
  const gameStateRepo = dbRepos.gameStateRepo ?? (store === "memory" ? new MemoryGameStateRepo() : null);
  const commandStream = store === "memory" ? new MemoryCommandStream({ roomStore }) : null;

  const isSplitMemory = topology === "split" && store === "memory";

  let gsLayer = null;
  let workerLayer = null;
  let apiLayer = null;
  let staticClientServer = null;
  let resolvedClientUrl = options.clientUrl ?? null;
  let dashboardHandlers = null;

  try {
    const { bindHost, advertisedHost } = resolveBindAndPublicHost({
      bind: options.bind,
      lan: options.lan,
    });

    if (!resolvedClientUrl) {
      for (const dir of [
        path.join(resolvedGameDir, "client/dist"),
        path.join(resolvedGameDir, "dist"),
      ]) {
        const exists = await fs.access(path.join(dir, "index.html")).then(
          () => true,
          () => false,
        );
        if (exists) {
          const clientPort = await resolvePort(
            options.port === "auto"
              ? "auto"
              : Number(options.port ?? 4300) + 11,
            {
              host: bindHost,
              auto: Boolean(options.autoPort || options.port === "auto"),
              avoid: avoidPorts,
            },
          );
          avoidPorts.add(clientPort);
          const clientApp = express();
          clientApp.use(express.static(dir, { etag: false }));
          staticClientServer = http.createServer(clientApp);
          await new Promise((resolve, reject) => {
            staticClientServer.once("error", reject);
            staticClientServer.listen(clientPort, bindHost, resolve);
          });
          resolvedClientUrl = `http://${advertisedHost}:${clientPort}/`;
          break;
        }
      }
    }

    if (manifest.executionModel === "sync_state") {
      gsLayer = await startGameServerLayer({
        ...options,
        catalogUtils,
        store,
        machineId,
        port:
          options.wsPort ??
          (options.port === "auto"
            ? "auto"
            : Number(options.port ?? 4300) + 10),
        autoPort: options.autoPort ?? options.port === "auto",
        delayController,
        bus: bus?.main,
        roomStore,
        wsTickets,
        reconnectTokens,
        publisher,
        commandStream,
        enableBridge: options.enableBridge ?? isSplitMemory,
        avoidPorts,
      });
      avoidPorts.add(gsLayer.port);
    }

    let currentManifest = manifest;
    const settingsPayload = () => ({
      role: "all",
      topology,
      store,
      machineId,
      manifest: currentManifest,
      apiUrl: apiLayer?.apiUrl ?? null,
      wsUrl: gsLayer?.wsUrl ?? null,
      clientUrl: resolvedClientUrl,
      frameUrl: resolvedClientUrl,
      delayMs: delayController.delayMs,
      transport: "websocket",
      wsAuthMode: options.wsAuthSecret ? "jwt" : "ticket",
      dbAdapter: loadedAdapter?.path ?? null,
      watchFiles: Boolean(options.watchFiles),
    });

    if (manifest.executionModel !== "singleplayer") {
      workerLayer = await startWorkerLayer({
        ...options,
        gameDir: resolvedGameDir,
        store,
        machineId,
        workerId,
        bus: bus?.worker,
        gameStateRepo,
        publisher,
        commandStream,
        onReload: (nextManifest) => {
          currentManifest = nextManifest;
          dashboardHandlers?.emit("reload", { version: nextManifest.version });
        },
        onBuildError: (err) => {
          dashboardHandlers?.emit("build-error", {
            message: err?.message ?? String(err),
          });
        },
      });
    }

    dashboardHandlers = createDashboardHandlers({
      getSettings: settingsPayload,
      updateSettings: (patch) => {
        if (patch?.delayMs !== undefined) {
          delayController.setDelayMs(patch.delayMs);
        }
        return settingsPayload();
      },
      getHealth: () =>
        gsLayer
          ? gsLayer.gameServer.health()
          : {
              status: "ok",
              topology,
              store,
              executionModel: currentManifest.executionModel,
            },
    });

    const useHttpBridge = isSplitMemory && Boolean(gsLayer);
    apiLayer = await startApiLayer({
      ...options,
      catalogUtils,
      store: useHttpBridge ? "http" : store,
      bridgeUrl: useHttpBridge ? gsLayer?.bridgeUrl : options.bridgeUrl,
      dbAdapter: loadedAdapter,
      delayController,
      commandStream,
      roomStore,
      wsTickets,
      publisher,
      port: options.apiPort ?? options.port ?? 4300,
      autoPort: options.autoPort ?? options.port === "auto",
      avoidPorts,
      preHandler: (req, res) => dashboardHandlers.handleRequest(req, res),
    });

    return {
      role: "all",
      topology,
      store,
      machineId,
      url: apiLayer.apiUrl,
      apiUrl: apiLayer.apiUrl,
      wsUrl: gsLayer?.wsUrl ?? null,
      clientUrl: resolvedClientUrl,
      delayController,
      api: apiLayer,
      gameServer: gsLayer,
      worker: workerLayer,
      publisher,
      dashboard: dashboardHandlers,
      async stop() {
        dashboardHandlers?.closeStreams();
        await apiLayer?.stop().catch(() => {});
        await workerLayer?.stop().catch(() => {});
        await gsLayer?.stop().catch(() => {});
        if (staticClientServer) {
          await new Promise((r) => {
            staticClientServer.close(r);
            staticClientServer.closeAllConnections?.();
          });
        }
      },
    };
  } catch (err) {
    dashboardHandlers?.closeStreams();
    await apiLayer?.stop().catch(() => {});
    await workerLayer?.stop().catch(() => {});
    await gsLayer?.stop().catch(() => {});
    if (staticClientServer) {
      await new Promise((r) => {
        staticClientServer.close(r);
        staticClientServer.closeAllConnections?.();
      });
    }
    throw err;
  }
}

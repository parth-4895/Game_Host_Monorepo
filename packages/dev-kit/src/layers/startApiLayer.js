import http from "node:http";
import { AppError, Errors } from "@game-portal/errors";
import { createGameServerClient } from "../client/GameServerClient.js";
import { createDevApiApp } from "../devApi/createDevApiApp.js";
import { createLocalGameServices } from "../devApi/createLocalGameServices.js";
import { resolveBindAndPublicHost, resolvePort } from "../network/ports.js";
import { createCatalogFromManifest, readManifestInput } from "./manifestCatalog.js";

/**
 * Start an independent starter Dev API layer (`/host/*`, `/api/rooms`, `/api/async-games`, `/api/singleplayer`).
 * Talks to an independent Game-Server + Worker over memory, loopback HTTP bridge, or Redis Streams.
 */
export async function startApiLayer({
  manifestPath,
  gameDir,
  catalogUtils = null,
  store = "memory",
  redisUrl = null,
  bridgeUrl = null,
  bridgeToken = null,
  wsAuthSecret = null,
  commandStream = null,
  roomStore = null,
  wsTickets = null,
  publisher = null,
  port = 4300,
  autoPort = false,
  bind = null,
  lan = false,
  avoidPorts = new Set(),
  requestMiddleware = null,
  extraOrigins = [],
  allowOrigin = null,
  extraConfig = {},
} = {}) {
  process.env.CONFIG_ENV_FILE ??= "none";
  if (!["memory", "redis", "http"].includes(store)) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "store", value: store });
  }
  if (store === "redis" && !redisUrl) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "redisUrl", reason: "store=redis requires --redis-url" });
  }
  if (store === "http" && !bridgeUrl) {
    throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "bridgeUrl", reason: "store=http requires --bridge-url" });
  }

  let resolvedCatalog = catalogUtils;
  let manifest = null;
  if (!resolvedCatalog) {
    const input = manifestPath ?? gameDir;
    if (!input) throw new AppError(Errors.DEVKIT_INVALID_OPTIONS, { field: "manifest/gameDir" });
    ({ manifest } = await readManifestInput(input));
    resolvedCatalog = createCatalogFromManifest(manifest);
  }

  const clientMode = store === "redis" ? "redis" : store === "http" ? "http" : "memory";
  const gameServerClient = createGameServerClient({
    mode: clientMode,
    wsAuthSecret,
    commandStream,
    roomStore,
    wsTickets,
    streamPublisher: publisher,
    bridgeUrl,
    bridgeToken,
    redisUrl,
  });
  await gameServerClient.start();

  const gameCommands = {
    send: async (cmd) => {
      if (clientMode === "http") {
        try {
          const data = await gameServerClient.runAsync(cmd);
          return { status: "done", ok: true, data };
        } catch (err) {
          return { status: "done", ok: false, error: { code: err.code ?? "E9001", reason: err.details?.reason ?? err.message } };
        }
      }
      return gameServerClient.commandClient.send(cmd);
    },
  };

  const localServices = createLocalGameServices({
    catalogUtils: resolvedCatalog,
    gamesDir: null,
    publisher: gameServerClient.publisher ?? publisher,
    gameCommands,
  });

  const { bindHost, advertisedHost } = resolveBindAndPublicHost({ bind, lan });
  const resolvedPort = await resolvePort(port, { host: bindHost, auto: autoPort, avoid: avoidPorts });

  const app = createDevApiApp({
    gameServerClient,
    wsAuthSecret,
    localServices,
    basePort: resolvedPort,
    paneCount: 8,
    extraOrigins,
    allowOrigin,
    requestMiddleware,
    extraConfig: {
      ...(manifest ? { gameId: manifest.gameId, displayName: manifest.displayName, version: manifest.version, executionModel: manifest.executionModel } : {}),
      store,
      ...extraConfig,
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(resolvedPort, bindHost, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  return {
    role: "api",
    store,
    host: bindHost,
    port: resolvedPort,
    apiUrl: `http://${advertisedHost}:${resolvedPort}`,
    app,
    server,
    gameServerClient,
    localServices,
    async stop() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
      await gameServerClient.stop();
    },
  };
}

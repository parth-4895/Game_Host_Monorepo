import http from "node:http";
import { AppError, Errors } from "@game-portal/errors";
import { createGameServerClient } from "../client/GameServerClient.js";
import { createDevApiApp } from "../devApi/createDevApiApp.js";
import { createLocalGameServices } from "../devApi/createLocalGameServices.js";
import { createDelayController } from "../middleware/delayControl.js";
import { attachDbAdapterToPublisher, buildDbBackedRepos, loadDbAdapter } from "../stores/dbAdapter.js";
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
  delayMs = 0,
  delayController = null,
  dbAdapter = null,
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
  preHandler = null,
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

  const loadedAdapter = typeof dbAdapter === "string" ? await loadDbAdapter(dbAdapter) : dbAdapter;
  const dbRepos = loadedAdapter ? buildDbBackedRepos(loadedAdapter) : {};

  const clientMode = store === "redis" ? "redis" : store === "http" ? "http" : "memory";
  const gameServerClient = createGameServerClient({
    mode: clientMode,
    wsAuthSecret,
    commandStream,
    roomStore: dbRepos.roomStore ?? roomStore,
    wsTickets,
    streamPublisher: publisher,
    bridgeUrl,
    bridgeToken,
    redisUrl,
  });
  await gameServerClient.start();

  const detachDbEvents = loadedAdapter?.onEvent
    ? attachDbAdapterToPublisher(gameServerClient.publisher ?? publisher, loadedAdapter)
    : () => {};
  const detachRedisEvents = [];
  if (loadedAdapter?.onEvent && clientMode === "redis") {
    for (const stream of ["game.finished", "match.completed", "score.submitted", "session.events"]) {
      detachRedisEvents.push(await gameServerClient.onEvent(stream, (ev, id) => loadedAdapter.onEvent(stream, ev, { id })));
    }
  }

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
    asyncGameRepo: dbRepos.asyncGameRepo,
    scoreSubmissionRepo: dbRepos.scoreSubmissionRepo,
    leaderboardRepo: dbRepos.leaderboardRepo,
  });

  const delay = delayController ?? createDelayController({ delayMs });
  const combinedMiddleware = (req, res, next) => {
    delay.httpMiddleware()(req, res, (err) => {
      if (err) return next(err);
      if (typeof requestMiddleware === "function") return requestMiddleware(req, res, next);
      next();
    });
  };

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
    requestMiddleware: combinedMiddleware,
    extraConfig: {
      ...(manifest ? { gameId: manifest.gameId, displayName: manifest.displayName, version: manifest.version, executionModel: manifest.executionModel } : {}),
      store,
      ...(loadedAdapter?.path ? { dbAdapter: loadedAdapter.path } : {}),
      ...extraConfig,
    },
  });

  const server = http.createServer((req, res) => {
    if (typeof preHandler === "function" && preHandler(req, res) === true) return;
    return app(req, res);
  });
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
    delayController: delay,
    dbAdapter: loadedAdapter,
    app,
    server,
    gameServerClient,
    localServices,
    async stop() {
      detachDbEvents();
      for (const fn of detachRedisEvents) await fn?.().catch(() => {});
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
      await gameServerClient.stop();
    },
  };
}

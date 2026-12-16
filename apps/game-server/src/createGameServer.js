import http from "node:http";
import { bootstrap } from "./bootstrap.js";
import { WssServer } from "./socket/WebSocketServer.js";
import { getLogger } from "@game-portal/observability";

const log = getLogger("game-server");

// config: plain values, no environment reads inside
// deps: optional; when omitted, the Redis implementations are built from config (production)
export function createGameServer(config = {}, deps = {}) {
  const port = Number(config.port ?? config.PORT ?? 3001);
  const host = config.host ?? "127.0.0.1";
  const machineId = config.machineId ?? config.MACHINE_ID ?? "local";
  const publicWsUrl =
    config.publicWsUrl ??
    config.PUBLIC_WS_URL ??
    `ws://${host === "0.0.0.0" ? "localhost" : host}:${port}`;

  if (config.transportMode) {
    process.env.TRANSPORT_MODE = config.transportMode;
  }

  const serverDeps = bootstrap(
    {
      ...config,
      MACHINE_ID: machineId,
      PUBLIC_WS_URL: publicWsUrl,
    },
    deps,
  );

  let actualPort = null;

  const httpServer = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          machineId,
          workers: serverDeps.workerHealth.getWorkers(),
          transport: serverDeps.transport.getStats(),
        }),
      );
      return;
    }
    if (typeof deps.onHttpRequest === "function" && deps.onHttpRequest(req, res) === true) {
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const sockets = new WssServer(
    httpServer,
    serverDeps.wsTokenVerifier,
    serverDeps.connectionManager,
    serverDeps.reconnectTokenRepo,
    { wsAuthSecret: serverDeps.wsAuthSecret, wrapSocket: deps.wrapSocket ?? null },
  );

  async function start() {
    await serverDeps.start();
    return new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(port, host, () => {
        const addr = httpServer.address();
        actualPort = typeof addr === "object" && addr ? addr.port : port;
        let resolvedWsUrl = `ws://${host === "0.0.0.0" ? "localhost" : host}:${actualPort}`;
        if (config.publicWsUrl) {
          const parsed = new URL(config.publicWsUrl);
          if (port === 0 || parsed.port === "0" || !parsed.port) {
            parsed.port = String(actualPort);
          }
          resolvedWsUrl = parsed.toString().replace(/\/$/, "");
        }
        if (serverDeps.roomManager) {
          serverDeps.roomManager.wsUrl = resolvedWsUrl;
        }
        log.info({ port: actualPort, host, machineId, publicWsUrl: resolvedWsUrl }, "ws server listening");
        resolve({ port: actualPort, wsUrl: resolvedWsUrl });
      });
    });
  }

  async function stop() {
    log.info("shutting down game-server");
    serverDeps.reconnectionManager.stop();
    await sockets.stop();
    await new Promise((resolve) => httpServer.close(resolve));
    await serverDeps.stop();
  }

  function health() {
    return {
      status: "ok",
      machineId,
      workers: serverDeps.workerHealth.getWorkers(),
      transport: serverDeps.transport.getStats(),
    };
  }

  return {
    start,
    stop,
    get port() {
      return actualPort ?? port;
    },
    get wsUrl() {
      return serverDeps.roomManager?.wsUrl ?? publicWsUrl;
    },
    health,
    commands: serverDeps.commandExecutor,
    roomStore: serverDeps.roomStore,
    roomManager: serverDeps.roomManager,
    wsTickets: serverDeps.wsTokenVerifier,
  };
}

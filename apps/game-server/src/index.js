// entry point of the game-server main process (ws server), started by pm2
import http from "http";
import { env } from "@game-portal/config";
import { bootstrap } from "./bootstrap.js";
import { WssServer } from "./socket/WebSocketServer.js";
import { getLogger, initLogging } from "@game-portal/observability";

initLogging({ service: "game-server" });
const log = getLogger("game-server");

const PORT = Number(process.env.GAME_SERVER_PORT ?? 3001);
const MACHINE_ID = process.env.MACHINE_ID ?? "local";
// the url clients use to reach this machine, handed out by the api with the ws ticket
const PUBLIC_WS_URL = process.env.PUBLIC_WS_URL ?? `ws://localhost:${PORT}`;

const deps = await bootstrap({
  REDIS_URL: env.REDIS_URL,
  BUS_REDIS_URL: env.BUS_REDIS_URL ?? env.REDIS_URL,
  MACHINE_ID,
  PUBLIC_WS_URL,
}).catch((err) => {
  log.fail(err, "game-server could not start", {}, "fatal");
  process.exit(1);
});

const httpServer = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        status: "ok",
        machineId: MACHINE_ID,
        workers: deps.workerHealth.getWorkers(),
        transport: deps.transport.getStats(),
      }),
    );
    return;
  }
  res.writeHead(404);
  res.end();
});
new WssServer(httpServer, deps.wsTokenVerifier, deps.connectionManager, deps.reconnectTokenRepo);

httpServer.listen(PORT, () => {
  log.info({ port: PORT, machineId: MACHINE_ID, publicWsUrl: PUBLIC_WS_URL }, "ws server listening");
});

async function shutdown(signal) {
  log.info({ signal }, "shutting down");
  httpServer.close();
  deps.heartbeat.stop();
  deps.workerHealth.stop();
  try {
    await deps.transport.shutdown();
    await deps.commandConsumer.stop();
    await deps.bus.stop();
  } finally {
    deps.redis.disconnect();
    deps.busPub.disconnect();
    deps.busSub.disconnect();
    process.exit(0);
  }
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// entry point of the game-server main process (ws server + singleplayer REST), started by pm2
import http from "http";
import express from "express";
import { env } from "@game-portal/config";
import { bootstrap } from "./bootstrap.js";
import { WssServer } from "./socket/WebSocketServer.js";
import { authMiddleware, corsMiddleware } from "./http/middleware.js";
import { createSingleplayerRouter } from "./http/singleplayerRoutes.js";
import { getLogger, initLogging } from "@game-portal/observability";

initLogging({ service: "game-server" });
const log = getLogger("game-server");

const PORT = env.GAME_SERVER_PORT;
const MACHINE_ID = process.env.MACHINE_ID ?? "local";
// the url clients use to reach this machine, handed out by the api with the ws ticket
const PUBLIC_WS_URL = process.env.PUBLIC_WS_URL ?? `ws://localhost:${PORT}`;

const deps = await bootstrap({
  REDIS_URL: env.REDIS_URL,
  BUS_REDIS_URL: env.BUS_REDIS_URL ?? env.REDIS_URL,
  MACHINE_ID,
  PUBLIC_WS_URL,
  DATABASE_URL: env.DATABASE_URL,
  SUPABASE_URL: env.SUPABASE_URL,
  SUPABASE_SECRET_KEY: env.SUPABASE_SECRET_KEY,
}).catch((err) => {
  log.fail(err, "game-server could not start", {}, "fatal");
  process.exit(1);
});

const app = express();
app.use(corsMiddleware(env.CORS_ORIGINS));
app.use(express.json({ limit: "64kb" }));
app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    machineId: MACHINE_ID,
    workers: deps.workerHealth.getWorkers(),
    transport: deps.transport.getStats(),
  });
});
if (deps.sessionManager) {
  app.use("/singleplayer", createSingleplayerRouter({
    sessionManager: deps.sessionManager,
    authMiddleware: authMiddleware(deps.authAdapter),
  }));
} else {
  log.warn("DATABASE_URL / SUPABASE settings missing: /singleplayer routes are off");
}

const httpServer = http.createServer(app);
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
    await deps.pool?.end();
  } finally {
    deps.redis.disconnect();
    deps.busPub.disconnect();
    deps.busSub.disconnect();
    process.exit(0);
  }
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

// entry point of the game-server main process (ws server), started by pm2
import http from "http";
import { env } from "@game-portal/config";
import { bootstrap } from "./bootstrap.js";
import { WssServer } from "./socket/WebSocketServer.js";

const PORT = Number(process.env.GAME_SERVER_PORT ?? 3001);
const MACHINE_ID = process.env.MACHINE_ID ?? "local";

const deps = await bootstrap({
  REDIS_URL: env.REDIS_URL,
  BUS_REDIS_URL: env.BUS_REDIS_URL ?? env.REDIS_URL,
  MACHINE_ID,
});

const httpServer = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", machineId: MACHINE_ID }));
    return;
  }
  res.writeHead(404);
  res.end();
});
new WssServer(httpServer, deps.wsTokenVerifier, deps.connectionManager);

httpServer.listen(PORT, () => {
  console.log(`[game-server]: ws server on port ${PORT} (machine ${MACHINE_ID})`);
});

async function shutdown(signal) {
  console.log(`[game-server]: received ${signal}, shutting down`);
  httpServer.close();
  try {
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

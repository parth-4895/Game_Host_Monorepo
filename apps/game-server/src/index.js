// entry point of the game-server main process (ws server), started by pm2
import { env } from "@game-portal/config";
import { createGameServer } from "./createGameServer.js";
import { internalReleaseClient } from "@game-portal/data/releases/InternalReleaseClient.js";
import { getLogger, initLogging } from "@game-portal/observability";

initLogging({ service: "game-server" });
const log = getLogger("game-server");

const PORT = env.GAME_SERVER_PORT;
const MACHINE_ID = process.env.MACHINE_ID ?? "local";
// the url clients use to reach this machine, handed out by the api with the ws ticket
const PUBLIC_WS_URL = process.env.PUBLIC_WS_URL ?? `ws://localhost:${PORT}`;
const releaseClient = internalReleaseClient();
if (env.NODE_ENV === 'PRODUCTION' && !releaseClient) throw new Error('Production requires RELEASE_API_URL; disk latest-version selection is disabled');

const server = createGameServer({
  port: PORT,
  releaseClient,
  machineId: MACHINE_ID,
  publicWsUrl: PUBLIC_WS_URL,
  wsAuthSecret: process.env.WS_AUTH_SECRET,
  REDIS_URL: env.REDIS_URL,
  BUS_REDIS_URL: env.BUS_REDIS_URL ?? env.REDIS_URL,
});

await server.start().catch((err) => {
  log.fail(err, "game-server could not start", {}, "fatal");
  process.exit(1);
});

async function shutdown(signal) {
  log.info({ signal }, "shutting down");
  try {
    await server.stop();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

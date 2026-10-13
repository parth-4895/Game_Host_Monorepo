import { Redis } from "ioredis";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("redis");

// one connection per call; a pub/sub subscriber needs its own connection
export function createRedisClient(url, name = "redis") {
  if (!url) {
    throw new AppError(Errors.REDIS_URL_MISSING, { connection: name });
  }
  const client = new Redis(url, { maxRetriesPerRequest: 3, family: 4 });

  // without this an error becomes an unhandled 'error' event and crashes the process
  client.on("error", (err) => {
    log.fail(new AppError(Errors.REDIS_CONNECTION_ERROR, { connection: name }, err), "redis connection error", {}, "warn");
  });
  client.on("ready", () => log.debug({ connection: name }, "redis connected"));
  return client;
}

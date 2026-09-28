import { Redis } from "ioredis";

// one connection per call; a pub/sub subscriber needs its own connection
export function createRedisClient(url, name = "redis") {
  if (!url) {
    throw new Error(`[redisClient]: url is required for ${name}`);
  }
  const client = new Redis(url, { maxRetriesPerRequest: 3 });

  // without this an error becomes an unhandled 'error' event and crashes the process
  client.on("error", (err) => {
    console.error(`[Redis:${name}] connection error:`, err.message);
  });
  return client;
}

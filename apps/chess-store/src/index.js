// chess-store: saves finished chess games into the chess schema (Supabase Postgres).
//   pnpm --filter chess-store start      needs REDIS_URL and DATABASE_URL (packages/config/.env)
import Redis from "ioredis";
import { env } from "@game-portal/config";
import { createPool, runStreamWorker } from "@game-portal/data";
import { ChessStoreConsumer } from "./ChessStoreConsumer.js";

runStreamWorker("chess-store", async () => {
  const pool = createPool(env.DATABASE_URL);
  const redis = new Redis(env.REDIS_URL);
  redis.on("error", (err) => console.error("[chess-store] redis error:", err.message));
  return { consumers: [new ChessStoreConsumer({ redis, pool })], pool, redis };
});

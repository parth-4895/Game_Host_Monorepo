import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
  path: path.join(__dirname, ".env"),
});

export const env = {
  SUPABASE_URL: process.env.SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
  WS_URL: process.env.WS_URL,
  // Required when wiring Postgres repos (pg Pool) and Redis repos (ioredis).
  DATABASE_URL: process.env.DATABASE_URL,
  REDIS_URL: process.env.REDIS_URL,

  // 'PRODUCTION' disables dev-only routes (dev login, test endpoints).
  NODE_ENV: (process.env.NODE_ENV ?? "development").toUpperCase(),
  API_PORT: Number(process.env.API_PORT ?? 3000),
  GAME_SERVER_PORT: Number(process.env.GAME_SERVER_PORT ?? 3001),

  // Browser origins allowed to call the API / game-server (web, shell,
  // shell-async). Comma-separated.
  CORS_ORIGINS: (process.env.CORS_ORIGINS ?? "http://localhost:5173,http://localhost:5174,http://localhost:5175")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  // machine local redis for the game-server main <-> worker pub/sub, falls back to REDIS_URL
  BUS_REDIS_URL: process.env.BUS_REDIS_URL,
};

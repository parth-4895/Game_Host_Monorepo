import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Embedders can disable file loading; injected runtimes need no production credentials.
if(process.env.CONFIG_ENV_FILE!=='none')dotenv.config({
  path: process.env.CONFIG_ENV_FILE??path.join(__dirname, ".env"),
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
  // STUN/TURN handed to players by the api (GET /api/rtc/ice, docs/WEBRTC_TRANSPORT.md)
  STUN_URLS: process.env.STUN_URLS,
  TURN_URLS: process.env.TURN_URLS,
  TURN_SECRET: process.env.TURN_SECRET,
  TURN_USERNAME: process.env.TURN_USERNAME,
  TURN_PASSWORD: process.env.TURN_PASSWORD,
  TURN_TTL_SEC: process.env.TURN_TTL_SEC,
  FORCE_TURN: process.env.FORCE_TURN,
  // machine local redis for the game-server main <-> worker pub/sub, falls back to REDIS_URL
  BUS_REDIS_URL: process.env.BUS_REDIS_URL,
};

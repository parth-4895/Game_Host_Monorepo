// apps/game-server/src/index.js
import http from 'node:http';
import express from 'express';
import { env } from '@game-portal/config';
import { bootstrap } from './bootstrap.js';
import { authMiddleware, corsMiddleware } from './http/middleware.js';
import { createSingleplayerRouter } from './http/singleplayerRoutes.js';

async function main() {
  const deps = await bootstrap({
    DATABASE_URL: env.DATABASE_URL,
    REDIS_URL: env.REDIS_URL,
    SUPABASE_URL: env.SUPABASE_URL,
    SUPABASE_SECRET_KEY: env.SUPABASE_SECRET_KEY,
  });

  const app = express();
  app.use(corsMiddleware(env.CORS_ORIGINS));
  app.use(express.json({ limit: '64kb' }));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.use('/singleplayer', createSingleplayerRouter({
    sessionManager: deps.sessionManager,
    authMiddleware: authMiddleware(deps.authAdapter),
  }));

  // The websocket server (socket/WebSocketServer.js) attaches to this same
  // http server's 'upgrade' event once rooms and matches are wired in.
  const server = http.createServer(app);
  server.listen(env.GAME_SERVER_PORT, () => {
    console.log(`[game-server] listening on ${env.GAME_SERVER_PORT}`);
  });

  const shutdown = async (signal) => {
    console.log(`[game-server] ${signal} received, shutting down`);
    server.close();
    await Promise.allSettled([deps.pool.end(), deps.redis.quit()]);
    process.exit(0);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[game-server] fatal error during startup:', err);
  process.exit(1);
});

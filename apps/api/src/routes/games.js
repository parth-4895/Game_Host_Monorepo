// apps/api/src/routes/games.js
// No direct imports of GameService — it is injected via the factory function,
// consistent with the API's DI pattern.

import { Router } from 'express';
import { GameError } from '../services/GameService.js';

// ---------------------------------------------------------------------------
// Maps every GameError.code to the appropriate HTTP status code.
// ---------------------------------------------------------------------------
const ERROR_STATUS = {
  // Validation
  GAME_ID_INVALID:            400,
  GAME_TYPE_INVALID:          400,
  GAME_STATUS_INVALID:        400,

  // Existence
  GAME_NOT_FOUND:             404,

  // Data layer
  GAMES_FETCH_FAILED:         500,
  GAME_FETCH_FAILED:          500,
  GAME_STATUS_FETCH_FAILED:   500,
  GAME_STATUS_UPDATE_FAILED:  500,
};

// Centralised error responder — keeps every catch block a one-liner.
function gameErrorResponse(res, error) {
  if (error instanceof GameError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[games route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function createGameRouter({ gameService, authMiddleware, NODE_ENV }) {
  const router = Router();

  // All game endpoints require authentication.
  router.use(authMiddleware);

  // ── Catalog ────────────────────────────────────────────────────────────────

  // GET /api/games?type=&tag=
  // All enabled games, optionally filtered by game_type and/or tag.
  router.get('/', async (req, res) => {
    try {
      const { type, tag } = req.query;
      const games = await gameService.getGames({ type, tag });
      return res.json(games);
    } catch (error) {
      return gameErrorResponse(res, error);
    }
  });

  // GET /api/games/:gameId
  // Full detail for one enabled game.
  router.get('/:gameId', async (req, res) => {
    try {
      const { gameId } = req.params;
      const game = await gameService.getGameDetail(gameId);
      return res.json(game);
    } catch (error) {
      return gameErrorResponse(res, error);
    }
  });

  // GET /api/games/:gameId/status
  router.get('/:gameId/status', async (req, res) => {
    try {
      const { gameId } = req.params;
      const status = await gameService.getGameStatus(gameId);
      return res.json(status);
    } catch (error) {
      return gameErrorResponse(res, error);
    }
  });

  // ── Admin ──────────────────────────────────────────────────────────────────

  // PATCH /api/games/:gameId/status
  // Body: { isEnabled }
  // TODO: gate behind a real admin/developer role. Until one exists this is
  // dev-only, like the /api/auth routes.
  if (NODE_ENV !== 'PRODUCTION') {
    router.patch('/:gameId/status', async (req, res) => {
      try {
        const { gameId } = req.params;
        const { isEnabled } = req.body;
        if (isEnabled === undefined) {
          return res.status(400).json({ error: 'isEnabled is required' });
        }
        const status = await gameService.setGameStatus(gameId, isEnabled);
        return res.json(status);
      } catch (error) {
        return gameErrorResponse(res, error);
      }
    });
  }

  return router;
}

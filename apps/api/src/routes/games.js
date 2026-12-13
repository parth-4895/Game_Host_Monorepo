// apps/api/src/routes/games.js
// No direct imports of GameService — it is injected via the factory function,
// consistent with the API's DI pattern.

import { Router } from 'express';
import { GameError } from '../services/GameService.js';
import { requireRole } from '../middleware/auth.js';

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
export function createGameRouter({ gameService, authMiddleware, releaseService = null }) {
  const router = Router();

  // All game endpoints require authentication.
  router.use(authMiddleware);
  router.get('/:gameId/release',async(req,res)=>{
    try {if(!releaseService)return res.status(503).json({code:'RELEASES_NOT_CONFIGURED'});
      return res.json(await releaseService.publicPublished(req.params.gameId));
    } catch(e) {return res.status(e.status??500).json({code:e.code??'RELEASE_ERROR'});}
  });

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
  // Body: { isEnabled }   Admins only (app_metadata.role, see middleware/auth.js).
  router.patch('/:gameId/status', requireRole('admin'), async (req, res) => {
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

  return router;
}

// apps/api/src/routes/leaderboard.js
// No direct imports of LeaderBoardService — it is injected via the factory
// function, consistent with the API's DI pattern.

import { Router } from 'express';
import { LeaderBoardError } from '../services/LeaderboardService.js';

// ---------------------------------------------------------------------------
// Maps every LeaderBoardError.code to the appropriate HTTP status code.
// ---------------------------------------------------------------------------
const ERROR_STATUS = {
  // Validation
  'LEADERBOARD.INVALID_GAMEID':   400,

  // Existence
  'LEADERBOARD.USER_NOT_FOUND':   404,
  'LEADERBOARD.GAME_NOT_FOUND':   404,

  // Data layer
  'LEADERBOARD.ERROR_GETTING_LEADERBOARD':        500,
  'LEADERBOARD.ERROR_GETTING_FRIEND_LEADERBOARD': 500,
  'LEADERBOARD.ERROR_GETTING_USER_RANK':          500,
};

// Centralised error responder — keeps every catch block a one-liner.
function leaderboardErrorResponse(res, error) {
  if (error instanceof LeaderBoardError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[leaderboard route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function createLeaderboardRouter({ leaderboardService, authMiddleware }) {
  const router = Router();

  // All leaderboard endpoints require authentication.
  router.use(authMiddleware);

  // GET /api/leaderboard/:gameId?limit=&offset=
  // Global board for a game. limit defaults to 20, max 100.
  router.get('/:gameId', async (req, res) => {
    try {
      const { gameId } = req.params;
      const { limit, offset } = req.query;
      const board = await leaderboardService.getGlobalRank(gameId, { limit, offset });
      return res.json(board);
    } catch (error) {
      return leaderboardErrorResponse(res, error);
    }
  });

  // GET /api/leaderboard/:gameId/friends
  // The authenticated user and their friends, ranked against each other.
  router.get('/:gameId/friends', async (req, res) => {
    try {
      const { userId } = req.user;
      const { gameId } = req.params;
      const board = await leaderboardService.getFriendRanking(userId, gameId);
      return res.json(board);
    } catch (error) {
      return leaderboardErrorResponse(res, error);
    }
  });

  // GET /api/leaderboard/:gameId/me
  // The authenticated user's personal best and global rank.
  router.get('/:gameId/me', async (req, res) => {
    try {
      const { userId } = req.user;
      const { gameId } = req.params;
      const standing = await leaderboardService.getUserStanding(userId, gameId);
      return res.json(standing);
    } catch (error) {
      return leaderboardErrorResponse(res, error);
    }
  });

  return router;
}

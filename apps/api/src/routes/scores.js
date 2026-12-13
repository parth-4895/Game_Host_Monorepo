// apps/api/src/routes/scores.js
import { Router } from 'express';
import { ScoreError } from '../services/ScoreService.js';
import { requireRole } from '../middleware/auth.js';

const ERROR_STATUS = {
  GAME_ID_INVALID:    400,
  GAME_NOT_FOUND:     404,
  GAME_FETCH_FAILED:  500,
  SCORE_FETCH_FAILED: 500,
};

function scoreErrorResponse(res, error) {
  if (error instanceof ScoreError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[scores route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

export function createScoresRouter({ scoreService, authMiddleware }) {
  const router = Router();
  router.use(authMiddleware);

  // GET /api/scores/flags?limit=
  // Open anomaly flags, oldest first. Defined before /:gameId routes.
  // Moderators and admins only (app_metadata.role, see middleware/auth.js).
  router.get('/flags', requireRole('moderator', 'admin'), async (req, res) => {
    try {
      return res.json(await scoreService.listOpenFlags(req.query.limit));
    } catch (error) {
      return scoreErrorResponse(res, error);
    }
  });

  // GET /api/scores/:gameId/streak
  // → { gameId, currentLength, longestLength, expiresAt, graceTokens }
  router.get('/:gameId/streak', async (req, res) => {
    try {
      return res.json(await scoreService.getStreak(req.user.userId, req.params.gameId));
    } catch (error) {
      return scoreErrorResponse(res, error);
    }
  });

  // GET /api/scores/:gameId/history?limit=
  // The caller's own recent submissions (accepted and flagged).
  router.get('/:gameId/history', async (req, res) => {
    try {
      const { userId } = req.user;
      return res.json(await scoreService.getHistory(userId, req.params.gameId, req.query.limit));
    } catch (error) {
      return scoreErrorResponse(res, error);
    }
  });

  return router;
}

// apps/api/src/routes/platform-score.js
import { Router } from 'express';
import { PlatformScoreError } from '../services/PlatformScoreService.js';

const ERROR_STATUS = {
  PLATFORM_SCORE_FETCH_FAILED: 500,
};

function platformScoreErrorResponse(res, error) {
  if (error instanceof PlatformScoreError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[platform-score route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

export function createPlatformScoreRouter({ platformScoreService, authMiddleware }) {
  const router = Router();
  router.use(authMiddleware);

  // GET /api/platform-score/top?limit=
  // Cross-game ranking. limit defaults to 20, max 100.
  router.get('/top', async (req, res) => {
    try {
      return res.json(await platformScoreService.getTop(req.query.limit));
    } catch (error) {
      return platformScoreErrorResponse(res, error);
    }
  });

  // GET /api/platform-score/me
  // → { score, matchesPlayed, wins }
  router.get('/me', async (req, res) => {
    try {
      return res.json(await platformScoreService.getMine(req.user.userId));
    } catch (error) {
      return platformScoreErrorResponse(res, error);
    }
  });

  return router;
}

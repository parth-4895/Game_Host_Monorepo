// apps/api/src/routes/singleplayer.js
// REST for singleplayer runs, called by the shell host's START_SESSION /
// END_SESSION commands. Response bodies match ResponseSchemas in
// @parthgoyal123/console-sdk-shared; SESSION_NOT_FOUND passes through to the game as-is.

import { Router } from 'express';
import { SessionError } from '../services/SessionManager.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sessionErrorResponse(res, error) {
  if(error?.name==='ReleaseError')return res.status(error.status).json({error:error.message,code:error.code});
  if (error instanceof SessionError) {
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  console.error('[singleplayer route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

export function createSingleplayerRouter({ sessionManager, authMiddleware }) {
  const router = Router();
  router.use(authMiddleware);

  // POST /api/singleplayer/sessions   Body: { gameId }
  // → { sessionId, startedAt }
  router.post('/sessions', async (req, res) => {
    const { gameId } = req.body ?? {};
    if (typeof gameId !== 'string' || !UUID_RE.test(gameId)) {
      return res.status(400).json({ error: 'gameId must be a valid uuid', code: 'GAME_ID_INVALID' });
    }
    try {
      return res.status(201).json(await sessionManager.start(req.user.userId, gameId, req.body.expectedReleaseId));
    } catch (error) {
      return sessionErrorResponse(res, error);
    }
  });

  // POST /api/singleplayer/sessions/:sessionId/end
  // Body: { completed: boolean, score?: number, metadata?: object }
  // → { sessionId, durationMs, score: { submissionId, storedScore, improved } | null }
  router.post('/sessions/:sessionId/end', async (req, res) => {
    const { completed, score, metadata } = req.body ?? {};
    if (typeof completed !== 'boolean') {
      return res.status(400).json({ error: 'completed must be a boolean', code: 'INVALID_REQUEST' });
    }
    try {
      const result = await sessionManager.end(req.user.userId, req.params.sessionId, { completed, score, metadata });
      return res.json(result);
    } catch (error) {
      return sessionErrorResponse(res, error);
    }
  });

  return router;
}

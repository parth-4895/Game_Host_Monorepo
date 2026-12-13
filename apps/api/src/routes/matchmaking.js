// apps/api/src/routes/matchmaking.js
// Public matchmaking for the shell's START_MATCHMAKING / CANCEL_MATCHMAKING (see
// services/MatchmakingService.js). The shell polls GET /:ticketId until it is matched,
// then joins the room with the wsAuthUrl like any other room.

import { Router } from 'express';
import { MatchmakingError } from '../services/MatchmakingService.js';

const ERROR_STATUS = {
  GAME_ID_INVALID:   400,
  GAME_TYPE_INVALID: 400,
  INVALID_REQUEST:   400,
  GAME_NOT_FOUND:    404,
  TICKET_NOT_FOUND:  404,
  GAME_FETCH_FAILED: 500,
};

function matchmakingErrorResponse(res, error) {
  if (error instanceof MatchmakingError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[matchmaking route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

const CRITERIA_MAX_BYTES = 2048; // CommandSchemas.START_MATCHMAKING: maxKbLimit(2)

export function createMatchmakingRouter({ authMiddleware, matchmakingService }) {
  const router = Router();
  router.use(authMiddleware);

  // POST /api/matchmaking/join   Body: { gameId, criteria? }
  // → { ticketId, estimatedWaitSeconds, pollIntervalMs }
  router.post('/join', async (req, res) => {
    try {
      const { gameId, criteria = null } = req.body ?? {};
      if (criteria !== null && JSON.stringify(criteria).length > CRITERIA_MAX_BYTES) {
        throw new MatchmakingError('criteria is larger than 2KB', 'INVALID_REQUEST');
      }
      return res.status(201).json(await matchmakingService.join(req.user.userId, gameId, criteria));
    } catch (error) {
      return matchmakingErrorResponse(res, error);
    }
  });

  // POST /api/matchmaking/cancel   Body: { ticketId } → { success }
  router.post('/cancel', async (req, res) => {
    try {
      const { ticketId } = req.body ?? {};
      if (typeof ticketId !== 'string' || !ticketId) {
        throw new MatchmakingError('ticketId is required', 'INVALID_REQUEST');
      }
      return res.json(await matchmakingService.cancel(req.user.userId, ticketId));
    } catch (error) {
      return matchmakingErrorResponse(res, error);
    }
  });

  // GET /api/matchmaking/:ticketId
  // → { status: 'waiting' | 'matched' | 'failed' | 'cancelled' | 'expired', ticketId, roomId?, wsAuthUrl?, code? }
  router.get('/:ticketId', async (req, res) => {
    try {
      return res.json(await matchmakingService.poll(req.user.userId, req.params.ticketId));
    } catch (error) {
      return matchmakingErrorResponse(res, error);
    }
  });

  return router;
}

// apps/api/src/routes/async-games.js
// Backend for apps/shell-async. Response bodies match the SDK's
// AsyncGameStateSchema, and error `code`s that are SDK error codes
// (MATCH_NOT_FOUND, STALE_STATE, NOT_YOUR_TURN, INVALID_MOVE) are passed
// straight through to the game by the shell.

import { Router } from 'express';
import { z } from 'zod';
import { AsyncGameError } from '../services/AsyncGameService.js';
import { validate } from '../middleware/validate.js';
import { rateLimit } from '../middleware/rateLimit.js';

const ERROR_STATUS = {
  GAME_ID_INVALID:      400,
  GAME_TYPE_INVALID:    400,
  PLAYER_COUNT_INVALID: 400,
  NOT_FRIENDS:          403,
  NOT_YOUR_TURN:        403,
  GAME_NOT_FOUND:       404,
  MATCH_NOT_FOUND:      404,
  USER_NOT_FOUND:       404,
  STALE_STATE:          409,
  INVALID_MOVE:         409,
  GAME_FETCH_FAILED:    500,
  GAME_SERVER_ERROR:    502,
  REQUEST_TIMEOUT:      503, // the game-server did not answer in time; nothing was saved
  FRIEND_LIST_FAILED:   500,
};

function asyncGameErrorResponse(res, error) {
  if(error?.name==='ReleaseError') return res.status(error.status).json({error:error.message,code:error.code});
  if (error instanceof AsyncGameError || error?.name === 'FriendError') {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[async-games route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

// Limits mirror AsyncCommandSchemas in @parthgoyal123/console-sdk-shared.
const jsonUnder = (kb) =>
  z.unknown().refine((v) => {
    try {
      return JSON.stringify(v ?? null).length <= kb * 1024;
    } catch {
      return false;
    }
  }, `must be JSON under ${kb}KB`);

const ListQuery = z.object({ gameId: z.string().uuid() });

// The game-server builds every state (the game's plugin): clients send only their moves.
const CreateBody = z.object({
  expectedReleaseId:z.string().uuid().optional(),
  gameId: z.string().uuid(),
  opponentIds: z.array(z.string().uuid()).min(1).max(7),
  settings: z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= 5 * 1024, 'must be JSON under 5KB').optional(),
});

const MoveBody = z.object({
  move: jsonUnder(10),
  expectedVersion: z.number().int().nonnegative(),
});

export function createAsyncGamesRouter({ asyncGameService, authMiddleware, redis }) {
  const router = Router();
  router.use(authMiddleware);

  // Writes are cheap to spam; reads are polled by shell-async every ~10s.
  const writeLimit = rateLimit(redis, { name: 'async-write', limit: 60, windowSec: 60 });

  // GET /api/async-games?gameId=
  // → { games: AsyncGameSummary[] } — the caller's active matches.
  router.get('/', validate({ query: ListQuery }), async (req, res) => {
    try {
      const { gameId } = req.valid.query;
      return res.json(await asyncGameService.listActive(req.user.userId, gameId));
    } catch (error) {
      return asyncGameErrorResponse(res, error);
    }
  });

  // POST /api/async-games   Body: { gameId, opponentIds, settings? }
  router.post('/', writeLimit, validate({ body: CreateBody }), async (req, res) => {
    try {
      const match = await asyncGameService.createMatch(req.user.userId, req.valid.body);
      return res.status(201).json(match);
    } catch (error) {
      return asyncGameErrorResponse(res, error);
    }
  });

  // GET /api/async-games/:matchId
  router.get('/:matchId', async (req, res) => {
    try {
      return res.json(await asyncGameService.getMatch(req.user.userId, req.params.matchId));
    } catch (error) {
      return asyncGameErrorResponse(res, error);
    }
  });

  // POST /api/async-games/:matchId/moves   Body: { move, expectedVersion }
  router.post('/:matchId/moves', writeLimit, validate({ body: MoveBody }), async (req, res) => {
    try {
      const { userId } = req.user;
      return res.json(await asyncGameService.submitMove(userId, req.params.matchId, req.valid.body));
    } catch (error) {
      return asyncGameErrorResponse(res, error);
    }
  });

  // POST /api/async-games/:matchId/resign
  router.post('/:matchId/resign', writeLimit, async (req, res) => {
    try {
      return res.json(await asyncGameService.resign(req.user.userId, req.params.matchId));
    } catch (error) {
      return asyncGameErrorResponse(res, error);
    }
  });

  return router;
}

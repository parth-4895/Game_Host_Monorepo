// apps/api/src/routes/circles.js
// No direct imports of CircleService — it is injected via the factory function,
// consistent with the API's DI pattern.

import { Router } from 'express';
import { CircleError } from '../services/CircleService.js';

// ---------------------------------------------------------------------------
// Maps every CircleError.code to the appropriate HTTP status code.
// ---------------------------------------------------------------------------
const ERROR_STATUS = {
  // Auth / identity
  CIRCLE_CREATOR_NOT_FOUND:               404,
  CIRCLE_CREATOR_IS_GUEST:                403,
  USER_NOT_FOUND:                         404,
  ASSIGNER_NOT_FOUND:                     404,
  ASSIGNEE_NOT_FOUND:                     404,
  REMOVER_NOT_FOUND:                      404,
  MEMBER_NOT_FOUND:                       404,
  H2H_MEMBER_NOT_FOUND:                   404,

  // Circle existence
  CIRCLE_NOT_FOUND:                       404,

  // Business rules
  CIRCLE_CLOSED:                          403,
  CIRCLE_CREATE_FAILED:                   500,
  CIRCLE_NOT_AUTHORIZED:                  403,
  CIRCLE_NOT_DELETED:                     500,
  MEMBER_ALREADY_EXISTS:                  409,
  MEMBER_NOT_ADDED:                       500,
  MEMBER_NOT_REMOVED:                     500,
  REMOVER_NOT_AUTHORIZED:                 403,
  HOST_CANNOT_BE_REMOVED:                 403,
  ASSIGNER_NOT_AUTHORIZED:                403,
  HOST_ROLE_PROTECTED:                    403,
  USE_LEAVE_CIRCLE_FOR_HOST:              400,
  USER_ROLE_NOT_CHANGED:                  500,
  LEAVE_CIRCLE_USER_NOT_FOUND:            404,
  LEAVE_CIRCLE_LAST_MEMBER:              400,
  LEAVE_CIRCLE_HOST_REASSIGNMENT_FAILED:  500,
  LEAVE_CIRCLE_ERROR:                     500,
  MEMBERS_FETCH_FAILED:                   500,
  CIRCLES_FETCH_FAILED:                   500,
  STATS_UPDATE_FAILED:                    500,
  H2H_FETCH_FAILED:                       500,
  H2H_RECORD_FAILED:                      500,
};

// Centralised error responder — keeps every catch block a one-liner.
function circleErrorResponse(res, error) {
  if (error instanceof CircleError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error('[circles route] Unexpected error:', error);
  return res.status(500).json({ error: 'Internal Server Error' });
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------
export function createCircleRouter({ circleService, authMiddleware }) {
  const router = Router();

  // All circle endpoints require authentication.
  router.use(authMiddleware);

  // ── Circle CRUD ────────────────────────────────────────────────────────────

  // POST /api/circles
  // Body: { circleName, type }
  router.post('/', async (req, res) => {
    try {
      const { userId } = req.user;
      const { circleName, type } = req.body;
      if (!circleName || !type) {
        return res.status(400).json({ error: 'circleName and type are required' });
      }
      const circle = await circleService.createCircle(circleName, type, userId);
      return res.status(201).json(circle);
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // DELETE /api/circles/:circleId
  router.delete('/:circleId', async (req, res) => {
    try {
      const { userId } = req.user;
      const { circleId } = req.params;
      await circleService.deleteCircle(userId, circleId);
      return res.status(204).send();
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // ── Membership ─────────────────────────────────────────────────────────────

  // POST /api/circles/:circleId/addmembers
  // Body: { userId, role }
  router.post('/:circleId/addmembers', async (req, res) => {
    try {
      const { circleId } = req.params;
      const { userId, role = 'member' } = req.body;
      if (!userId) {
        return res.status(400).json({ error: 'userId is required' });
      }
      await circleService.addMember(circleId, userId, role);
      return res.status(201).json({ message: 'Member added' });
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // DELETE /api/circles/:circleId/deletemembers/:userId
  // Removes a member. The authenticated user is the one doing the removing.
  router.delete('/:circleId/deletemembers/:userId', async (req, res) => {
    try {
      const { userId: removingUserId } = req.user;
      const { circleId, userId } = req.params;
      await circleService.removeMember(circleId, userId, removingUserId);
      return res.status(204).send();
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // PATCH /api/circles/:circleId/members/:userId/role
  // Body: { newRole }
  router.patch('/:circleId/members/:userId/role', async (req, res) => {
    try {
      const { userId: assignerId } = req.user;
      const { circleId, userId: assigneeId } = req.params;
      const { newRole } = req.body;
      if (!newRole) {
        return res.status(400).json({ error: 'newRole is required' });
      }
      await circleService.changeUserRoles(circleId, assignerId, assigneeId, newRole);
      return res.status(200).json({ message: 'Role updated' });
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // POST /api/circles/:circleId/leave
  // Authenticated user leaves the circle.
  router.post('/:circleId/leave', async (req, res) => {
    try {
      const { userId } = req.user;
      const { circleId } = req.params;
      await circleService.leaveCircle(userId, circleId);
      return res.status(204).send();
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // ── Read / query ───────────────────────────────────────────────────────────

  // GET /api/circles/me
  // All circles the authenticated user belongs to, with membership context.
  // NOTE: must be defined BEFORE /:circleId to avoid 'me' being matched as an ID.
  router.get('/me', async (req, res) => {
    try {
      const { userId } = req.user;
      const circles = await circleService.getCirclesForUser(userId);
      return res.json(circles);
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // GET /api/circles/:circleId/members
  // Enriched member list with roles and join dates.
  router.get('/:circleId/members', async (req, res) => {
    try {
      const { circleId } = req.params;
      const members = await circleService.getMembersWithDetails(circleId);
      return res.json(members);
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // ── Game stats ─────────────────────────────────────────────────────────────

  // POST /api/circles/:circleId/stats
  // Body: { gameId, sessionData }
  router.post('/:circleId/stats', async (req, res) => {
    try {
      const { circleId } = req.params;
      const { gameId, sessionData } = req.body;
      if (!gameId || !sessionData) {
        return res.status(400).json({ error: 'gameId and sessionData are required' });
      }
      const stats = await circleService.updateStats(circleId, gameId, sessionData);
      return res.json(stats);
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // GET /api/circles/:circleId/h2h?userA=&userB=&gameId=
  router.get('/:circleId/h2h', async (req, res) => {
    try {
      const { circleId } = req.params;
      const { userA, userB, gameId } = req.query;
      if (!userA || !userB || !gameId) {
        return res.status(400).json({ error: 'userA, userB, and gameId are required query params' });
      }
      const record = await circleService.getHeadToHead(circleId, userA, userB, gameId);
      return res.json(record);
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  // POST /api/circles/:circleId/h2h
  // Body: { userA, userB, gameId, stats }
  router.post('/:circleId/h2h', async (req, res) => {
    try {
      const { circleId } = req.params;
      const { userA, userB, gameId, stats } = req.body;
      if (!userA || !userB || !gameId || !stats) {
        return res.status(400).json({ error: 'userA, userB, gameId, and stats are required' });
      }
      const record = await circleService.recordHeadToHead(circleId, userA, userB, gameId, { stats });
      return res.json(record);
    } catch (error) {
      return circleErrorResponse(res, error);
    }
  });

  return router;
}

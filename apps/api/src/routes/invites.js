// apps/api/src/routes/invites.js
// No direct imports of InviteService or authMiddleware — both are injected
// via the factory function, consistent with the api's DI pattern.
// InviteService instance is created in bootStrap.js and passed through mountRoutes.

import { Router } from "express";
import { InviteError } from "../services/InviteService.js";

// Maps every InviteError.code to the appropriate HTTP status.
// inviteErrorResponse uses this so each catch block stays a one-liner.
const ERROR_STATUS = {
  INVITE_NOT_FOUND:           404,
  INVITE_NOT_ACTIVE:          410, // Gone — invite expired or used
  INVITE_LIMIT_REACHED:       410,
  ROOM_NOT_FOUND:             404,
  ROOM_NOT_JOINABLE:          409,
  ROOM_MEMBERSHIP_REQUIRED:   403,
  CIRCLE_MEMBERSHIP_REQUIRED: 403,
  ALREADY_FRIENDS:            409,
  UNSUPPORTED_INVITE_TYPE:    422,
  UNKNOWN_INVITE_TYPE:        422,
};

// Sends the right HTTP response for any error thrown by InviteService.
// Known InviteErrors get a specific status from ERROR_STATUS.
// Anything else is an unexpected failure and becomes a 500.
function inviteErrorResponse(res, error) {
  if (error instanceof InviteError) {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error("[invites route]", error);
  return res.status(500).json({ error: "Internal Server Error" });
}

export function createInviteRouter({ inviteService, authMiddleware }) {
  const router = Router();

  // All invite endpoints require authentication.
  // resolveInvite is intentionally exempt (mounted before this middleware)
  // so unauthenticated clients on an invite landing page can look up invite metadata.
  router.use(authMiddleware);

  // POST /api/invites/circle
  router.post("/circle", async (req, res) => {
    try {
      const { userId } = req.user;
      const { targetUserId, circleId, maxUses } = req.body;
      const invite = await inviteService.createCircleInvite({
        creatorUserId: userId,
        targetUserId,
        circleId,
        maxUses,
      });
      return res.status(201).json(invite);
    } catch (error) {
      return inviteErrorResponse(res, error);
    }
  });

  // POST /api/invites/room
  router.post("/room", async (req, res) => {
    try {
      const { userId } = req.user;
      const { targetUserId, roomCode } = req.body;
      const invite = await inviteService.createRoomInvite({
        creatorUserId: userId,
        targetUserId,
        roomCode,
      });
      return res.status(201).json(invite);
    } catch (error) {
      return inviteErrorResponse(res, error);
    }
  });

  // POST /api/invites/friend
  router.post("/friend", async (req, res) => {
    try {
      const { userId } = req.user;
      const { targetUserId } = req.body;
      const invite = await inviteService.createFriendInvite({
        creatorUserId: userId,
        targetUserId,
      });
      return res.status(201).json(invite);
    } catch (error) {
      return inviteErrorResponse(res, error);
    }
  });

  // GET /api/invites/resolve/:code — public, no auth needed (invite landing page)
  router.get("/resolve/:code", async (req, res) => {
    try {
      const { code } = req.params;
      const resolved = await inviteService.resolveInvite(code);
      return res.json(resolved);
    } catch (error) {
      return inviteErrorResponse(res, error);
    }
  });

  // POST /api/invites/:code/accept
  router.post("/:code/accept", async (req, res) => {
    try {
      const { userId } = req.user;
      const { code } = req.params;
      const result = await inviteService.acceptInvite(code, userId);
      return res.json(result);
    } catch (error) {
      return inviteErrorResponse(res, error);
    }
  });

  // POST /api/invites/:code/decline
  router.post("/:code/decline", async (req, res) => {
    try {
      const { userId } = req.user;
      const { code } = req.params;
      await inviteService.declineInvite(code, userId);
      return res.status(204).send();
    } catch (error) {
      return inviteErrorResponse(res, error);
    }
  });

  return router;
}
// apps/api/src/routes/invites.js
// No direct imports of InviteService or authMiddleware — both are injected
// via the factory function, consistent with the API's DI pattern.

import { Router } from "express";
import { InviteError } from "../services/InviteService.js";

// Maps every InviteError.code to the appropriate HTTP status.
// Anything not listed here falls back to 400 for a recognised InviteError,
// or 500 for anything unexpected.
const ERROR_STATUS = {
  INVITE_NOT_FOUND:           404,
  ROOM_NOT_FOUND:             404,
  CIRCLE_MEMBERSHIP_REQUIRED: 403,
  ROOM_MEMBERSHIP_REQUIRED:   403,
  INVITE_NOT_FOR_YOU:         403,
  ROOM_NOT_JOINABLE:          409,
  ALREADY_FRIENDS:            409,
  INVITE_NOT_ACTIVE:          410, // 410 Gone — invite expired or consumed
  INVITE_LIMIT_REACHED:       410,
  UNSUPPORTED_INVITE_TYPE:    422,
  UNKNOWN_INVITE_TYPE:        422,
  ACCEPT_INVITE_FAILED:       500,
  DECLINE_INVITE_FAILED:      500,
};

// Sends the right HTTP response for any error thrown by InviteService.
// Uses both instanceof and error?.name === "InviteError" for cross-boundary resilience.
function sendInviteError(res, error) {
  if (error instanceof InviteError || error?.name === "InviteError") {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error("[invites router]:", error);
  return res.status(500).json({ error: "Internal Server Error" });
}

/**
 * Factory function to mount invite routes.
 * Supports both { inviteService, authMiddleware } and { services: { invite }, authMiddleware }
 * for seamless compatibility across bootstrap / DI conventions.
 */
export function createInviteRouter(deps) {
  const inviteService = deps.inviteService ?? deps.services?.invite;
  const { authMiddleware } = deps;
  const router = Router();

  if (!inviteService) {
    throw new Error("[invites router]: InviteService dependency is missing.");
  }

  // ── Public — no auth ────────────────────────────────────────────────────────
  // Lets an invite landing page resolve a code before the visitor logs in.
  // Mounted BEFORE router.use(authMiddleware) so it is truly public.
  router.get("/resolve/:code", async (req, res) => {
    try {
      const { code } = req.params;
      if (!code) {
        return res.status(400).json({ error: "Invite code is required" });
      }
      const resolved = await inviteService.resolveInvite(code);
      return res.status(200).json({ invite: resolved });
    } catch (error) {
      return sendInviteError(res, error);
    }
  });

  // ── Everything below requires authentication ───────────────────────────────
  router.use(authMiddleware);

  // ── Handlers (shared by RESTful & action-based endpoints) ───────────────────

  const handleCreateCircleInvite = async (req, res) => {
    const { targetUserId, circleId, maxUses = 1 } = req.body;
    const userId = req.user?.userId;

    if (!targetUserId || !circleId) {
      return res.status(400).json({ error: "targetUserId and circleId are required" });
    }
    if (targetUserId === userId) {
      return res.status(400).json({ error: "Cannot invite yourself" });
    }

    try {
      const invite = await inviteService.createCircleInvite({
        creatorUserId: userId,
        targetUserId,
        circleId,
        maxUses,
      });
      return res.status(201).json({ invite });
    } catch (error) {
      return sendInviteError(res, error);
    }
  };

  const handleCreateRoomInvite = async (req, res) => {
    const { targetUserId, roomCode } = req.body;
    const userId = req.user?.userId;

    if (!targetUserId || !roomCode) {
      return res.status(400).json({ error: "targetUserId and roomCode are required" });
    }
    if (targetUserId === userId) {
      return res.status(400).json({ error: "Cannot invite yourself" });
    }

    try {
      // maxUses is not accepted here — room invites are always single-use
      const invite = await inviteService.createRoomInvite({
        creatorUserId: userId,
        targetUserId,
        roomCode,
      });
      return res.status(201).json({ invite });
    } catch (error) {
      return sendInviteError(res, error);
    }
  };

  const handleCreateFriendInvite = async (req, res) => {
    const { targetUserId, maxUses = 1 } = req.body;
    const userId = req.user?.userId;

    if (!targetUserId) {
      return res.status(400).json({ error: "targetUserId is required" });
    }
    if (targetUserId === userId) {
      return res.status(400).json({ error: "Cannot friend-invite yourself" });
    }

    try {
      const invite = await inviteService.createFriendInvite({
        creatorUserId: userId,
        targetUserId,
        maxUses,
      });
      return res.status(201).json({ invite });
    } catch (error) {
      return sendInviteError(res, error);
    }
  };

  const handleAcceptInvite = async (req, res) => {
    const code = req.params.code || req.body.code;
    const userId = req.user?.userId;

    if (!code) {
      return res.status(400).json({ error: "Invite code is required" });
    }

    try {
      const result = await inviteService.acceptInvite(code, userId);
      return res.status(200).json({ result });
    } catch (error) {
      return sendInviteError(res, error);
    }
  };

  const handleDeclineInvite = async (req, res) => {
    const code = req.params.code || req.body.code;
    const userId = req.user?.userId;

    if (!code) {
      return res.status(400).json({ error: "Invite code is required" });
    }

    try {
      await inviteService.declineInvite(code, userId);
      return res.status(200).json({ message: "Successfully declined", code });
    } catch (error) {
      return sendInviteError(res, error);
    }
  };

  const handleFetchInvites = async (req, res) => {
    try {
      const userId = req.user?.userId;
      const all = await inviteService.fetchAll(userId);

      const shape = (invite) => ({
        id: invite.id,
        code: invite.code,
        type: invite.type,
        status: invite.status,
        expiresAt: invite.expiresAt,
        usedCount: invite.usedCount,
        maxUses: invite.maxUses,
        circleId: invite.circleId,
        gameId: invite.gameId,
        roomCode: invite.roomCode,
        createdAt: invite.createdAt,
      });

      const invitesSent = all
        .filter((invite) => invite.creatorUserId === userId)
        .map((invite) => ({
          ...shape(invite),
          receiver: invite.targetUserId,
        }));

      const invitesReceived = all
        .filter((invite) => invite.targetUserId === userId)
        .map((invite) => ({
          ...shape(invite),
          sender: invite.creatorUserId,
        }));

      return res.status(200).json({ invitesSent, invitesReceived });
    } catch (error) {
      return sendInviteError(res, error);
    }
  };

  // ── Route Bindings ─────────────────────────────────────────────────────────

  // Circle invites
  router.post("/circle", handleCreateCircleInvite);
  router.post("/createCircleInvite", handleCreateCircleInvite);

  // Room invites
  router.post("/room", handleCreateRoomInvite);
  router.post("/createRoomInvite", handleCreateRoomInvite);

  // Friend invites
  router.post("/friend", handleCreateFriendInvite);
  router.post("/createFriendInvite", handleCreateFriendInvite);

  // Accept invites (supports URL param /:code/accept or body /acceptInvite)
  router.post("/:code/accept", handleAcceptInvite);
  router.post("/acceptInvite", handleAcceptInvite);

  // Decline invites (supports URL param /:code/decline or body /declineInvite)
  router.post("/:code/decline", handleDeclineInvite);
  router.post("/declineInvite", handleDeclineInvite);

  // Fetch invites (supports GET / and GET /fetchInvites)
  router.get("/", handleFetchInvites);
  router.get("/fetchInvites", handleFetchInvites);

  return router;
}

// Named alias matching alternative convention
export const invitesRoutes = createInviteRouter;
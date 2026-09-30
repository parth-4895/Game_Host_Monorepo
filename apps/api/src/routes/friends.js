import { Router } from "express";

const ERROR_STATUS = {
  SELF_FRIEND_REQUEST: 400,
  ALREADY_FRIENDS: 409,
  REQUEST_ALREADY_PENDING: 409,
  NO_PENDING_REQUEST: 404,
  CANNOT_ACCEPT_OWN_REQUEST: 400,
  NOT_FRIENDS: 404,
  USER_ID_INVALID: 400,
  USER_NOT_FOUND: 404,
  FRIEND_LIST_FAILED: 500,
};

function sendFriendError(res, error) {
  if (error?.name === "FriendError") {
    const status = ERROR_STATUS[error.code] ?? 400;
    return res.status(status).json({ error: error.message, code: error.code });
  }
  console.error("[friends router]:", error);
  return res.status(500).json({ error: "Internal server error" });
}

export function friendsRoutes({ friendService, authMiddleware }) {
  const router = Router();

  // All friend routes require auth — no public read here, unlike
  // invites.js's resolve endpoint.
  router.use(authMiddleware);

  router.get("/", async (req, res) => {
    try {
      const friends = await friendService.listFriends(req.user.userId);
      return res.status(200).json({ friends });
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.get("/pending", async (req, res) => {
    try {
      const pending = await friendService.listPendingRequests(req.user.userId);
      return res.status(200).json(pending); // { incoming: [...], outgoing: [...] }
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.get("/recent", async (req, res) => {
    try {
      const windowMs = Number(req.query.windowMs) || 24 * 60 * 60 * 1000;
      const friends = await friendService.getRecentlyActiveFriends(req.user.userId, windowMs);
      return res.status(200).json({ friends });
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.get("/:otherUserId/status", async (req, res) => {
    try {
      const status = await friendService.getFriendshipStatus(req.user.userId, req.params.otherUserId);
      return res.status(200).json({ status }); // 'none' | 'pending' | 'friends' | ...
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.get("/:otherUserId/mutual", async (req, res) => {
    try {
      const mutual = await friendService.getMutualFriends(req.user.userId, req.params.otherUserId);
      return res.status(200).json({ mutual });
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.post("/request", async (req, res) => {
    const { targetUserId } = req.body;
    if (!targetUserId) {
      return res.status(400).json({ error: "targetUserId is required" });
    }
    try {
      const result = await friendService.sendRequest(req.user.userId, targetUserId);
      return res.status(201).json(result);
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.post("/:requesterId/accept", async (req, res) => {
    try {
      const result = await friendService.acceptRequest(req.user.userId, req.params.requesterId);
      return res.status(200).json(result);
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.post("/:requesterId/decline", async (req, res) => {
    try {
      const result = await friendService.declineRequest(req.user.userId, req.params.requesterId);
      return res.status(200).json(result);
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  router.delete("/:friendId", async (req, res) => {
    try {
      const result = await friendService.removeFriend(req.user.userId, req.params.friendId);
      return res.status(200).json(result);
    } catch (error) {
      return sendFriendError(res, error);
    }
  });

  return router;
}

// NOTE: GET /friends/stream (SSE presence) is intentionally not here.
// It needs a live online/offline data source that doesn't exist yet —
// still waiting on your answer to that from a couple turns back.
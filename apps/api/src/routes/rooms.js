// apps/api/src/routes/rooms.js
// Room commands for the game-server go through GameServerCommandClient (redis streams).
// A command answered within the wait time returns its result directly, otherwise the
// response is 202 with a requestId and the result is read from /api/commands/:requestId.

import crypto from "crypto";
import { Router } from "express";
import { GameCommandError } from "../services/GameServerCommandClient.js";

// Maps the error codes from the game-server (and the command client) to HTTP statuses.
const ERROR_STATUS = {
  UNSUPPORTED_COMMAND: 400,
  INVALID_PAYLOAD:     400,
  CANNOT_KICK_SELF:    400,
  NOT_HOST:            403,
  ROOM_NOT_FOUND:      404,
  NOT_IN_ROOM:         404,
  ALREADY_LEFT:        409,
  WRONG_PHASE:         409,
  ROOM_NOT_JOINABLE:   409,
  CREATE_ROOM_FAILED:  422,
  ROOM_NOT_ROUTABLE:   503,
};

// Sends the HTTP response for a command result (pending, failed or done).
export function commandResponse(res, result, successStatus = 200, extra = {}) {
  if (result.status === "pending") {
    return res.status(202).json({
      requestId: result.requestId,
      status: "pending",
      resultUrl: `/api/commands/${result.requestId}`,
    });
  }
  if (!result.ok) {
    return res
      .status(ERROR_STATUS[result.error.code] ?? 400)
      .json({ error: result.error.message, code: result.error.code, requestId: result.requestId });
  }
  return res.status(successStatus).json({ requestId: result.requestId, ...result.data, ...extra });
}

function errorResponse(res, error) {
  if (error instanceof GameCommandError) {
    return res.status(ERROR_STATUS[error.code] ?? 400).json({ error: error.message, code: error.code });
  }
  console.error("[rooms route]", error);
  return res.status(500).json({ error: "Internal Server Error" });
}

// Same Idempotency-Key from the same user -> same requestId -> the command runs once.
function requestIdFor(req) {
  const key = req.get("Idempotency-Key");
  if (!key) return undefined;
  return crypto.createHash("sha256").update(`${req.user.userId}:${key}`).digest("hex").slice(0, 32);
}

export function createRoomsRouter({ authMiddleware, gameCommands, roomStateRepo, wsTicketRepo }) {
  const router = Router();
  router.use(authMiddleware);

  // one time ws ticket (20s) for the machine that holds the room
  async function issueTicket(userId, roomId, wsUrl) {
    const token = crypto.randomBytes(32).toString("hex");
    await wsTicketRepo.saveToken(userId, roomId, token);
    return `${wsUrl}/ws?token=${token}`;
  }

  // POST /api/rooms  { gameId, settings? } -> room + ws ticket for the host
  router.post("/", async (req, res) => {
    try {
      const { userId } = req.user;
      const { gameId, settings } = req.body ?? {};
      if (typeof gameId !== "string" || !gameId) {
        return res.status(400).json({ error: "gameId is required", code: "INVALID_PAYLOAD" });
      }
      const result = await gameCommands.send({
        command: "CREATE_ROOM",
        userId,
        payload: { gameId, settings },
        requestId: requestIdFor(req),
      });
      if (result.status === "done" && result.ok) {
        const wsAuthUrl = await issueTicket(userId, result.data.roomId, result.data.wsUrl);
        return commandResponse(res, result, 201, { wsAuthUrl });
      }
      return commandResponse(res, result);
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // POST /api/rooms/:roomId/ticket -> ws ticket to join (or rejoin) the room
  router.post("/:roomId/ticket", async (req, res) => {
    try {
      const { userId } = req.user;
      let room;
      try {
        room = await roomStateRepo.getRoom(req.params.roomId);
      } catch {
        return res.status(404).json({ error: "Room not found", code: "ROOM_NOT_FOUND" });
      }
      const player = room.players.find((p) => p.playerId === userId);
      // a player who left a running match never gets back in
      const joinable =
        (room.phase === "waiting" && (player || room.players.length < room.maxPlayer)) ||
        (room.phase === "PLAYING" && player && player.connectionStatus !== "left");
      if (!joinable) {
        return res.status(409).json({ error: "Room is not joinable", code: "ROOM_NOT_JOINABLE" });
      }
      const wsAuthUrl = await issueTicket(userId, room.roomId, room.wsUrl);
      return res.status(200).json({ roomId: room.roomId, wsAuthUrl });
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // POST /api/rooms/:roomId/leave
  router.post("/:roomId/leave", async (req, res) => {
    try {
      const result = await gameCommands.send({
        command: "LEAVE_ROOM",
        userId: req.user.userId,
        roomId: req.params.roomId,
        requestId: requestIdFor(req),
      });
      return commandResponse(res, result);
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // POST /api/rooms/:roomId/kick  { targetUserId, reason? }
  router.post("/:roomId/kick", async (req, res) => {
    try {
      const { targetUserId, reason } = req.body ?? {};
      const result = await gameCommands.send({
        command: "KICK_PLAYER",
        userId: req.user.userId,
        roomId: req.params.roomId,
        payload: { targetUserId, reason },
        requestId: requestIdFor(req),
      });
      return commandResponse(res, result);
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  // DELETE /api/rooms/:roomId
  router.delete("/:roomId", async (req, res) => {
    try {
      const result = await gameCommands.send({
        command: "DELETE_ROOM",
        userId: req.user.userId,
        roomId: req.params.roomId,
        requestId: requestIdFor(req),
      });
      return commandResponse(res, result);
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  return router;
}

// GET /api/commands/:requestId -> result of a deferred (202) command
export function createCommandsRouter({ authMiddleware, gameCommands }) {
  const router = Router();
  router.use(authMiddleware);

  router.get("/:requestId", async (req, res) => {
    try {
      const result = await gameCommands.getResult(req.params.requestId, req.user.userId);
      if (!result) {
        return res.status(404).json({ error: "Unknown or expired request", code: "REQUEST_NOT_FOUND" });
      }
      return commandResponse(res, result);
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  return router;
}

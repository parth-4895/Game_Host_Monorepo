// apps/api/src/routes/rooms.js
// Room commands for the game-server go through GameServerCommandClient (redis streams).
// A command answered within the wait time returns its result directly, otherwise the
// response is 202 with a requestId and the result is read from /api/commands/:requestId.

import crypto from "crypto";
import { Router } from "express";
import { AppError, Errors, isAppError, statusOf } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";
import { issueWsTicket } from "../services/wsTickets.js";
import { validateRoomJoin } from "@game-portal/data/rooms/validateRoomJoin.js";

const log = getLogger("api-rooms");

// Errors are answered with their code only: { code, requestId? }.
// The http status and the explanation come from packages/errors/errorCatalog.js.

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
    return res.status(statusOf(result.error.code)).json({ code: result.error.code, requestId: result.requestId });
  }
  return res.status(successStatus).json({ requestId: result.requestId, ...result.data, ...extra });
}

function errorResponse(res, error) {
  if(error?.name==='ReleaseError')return res.status(error.status).json({code:error.code});
  if (isAppError(error)) {
    log.fail(error, "request refused", {}, error.status >= 500 ? "error" : "debug");
    return res.status(error.status).json(error.toClient());
  }
  const internal = new AppError(Errors.INTERNAL_ERROR, { original: error?.message }, error);
  log.fail(internal, "request failed");
  return res.status(500).json(internal.toClient());
}

// Same Idempotency-Key from the same user -> same requestId -> the command runs once.
function requestIdFor(req) {
  const key = req.get("Idempotency-Key");
  if (!key) return undefined;
  return crypto.createHash("sha256").update(`${req.user.userId}:${key}`).digest("hex").slice(0, 32);
}

export function createRoomsRouter({ authMiddleware, gameCommands, roomStateRepo, wsTicketRepo, releaseService = null }) {
  const router = Router();
  router.use(authMiddleware);

  const issueTicket = (userId, roomId, wsUrl) => issueWsTicket(wsTicketRepo, userId, roomId, wsUrl);
  router.get('/:roomId/release',async(req,res)=>{
    try {
      const room=await roomStateRepo.getRoom(req.params.roomId);validateRoomJoin(room,req.user.userId);
      if(!releaseService || !room.releaseId)return res.status(404).json({code:'RELEASE_UNAVAILABLE'});
      return res.json(await releaseService.publicPinned(room.releaseId));
    } catch(e){return res.status(e.status??500).json({code:e.code??'RELEASE_ERROR'});}
  });

  // POST /api/rooms  { gameId, settings? } -> room + ws ticket for the host
  router.post("/", async (req, res) => {
    try {
      const { userId } = req.user;
      const { gameId, settings, expectedReleaseId } = req.body ?? {};
      if (typeof gameId !== "string" || !gameId) {
        throw new AppError(Errors.COMMAND_BAD_REQUEST, { field: "gameId" });
      }
      const result = await gameCommands.send({
        command: "CREATE_ROOM",
        userId,
        payload: { gameId, settings, ...(expectedReleaseId?{expectedReleaseId}:{}) },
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
      const room = await roomStateRepo.getRoom(req.params.roomId); // ROOM_NOT_FOUND if missing
      validateRoomJoin(room, userId); // throws AppError on left / full / not-joinable
      const release = room.releaseId && releaseService ? await releaseService.publicPinned(room.releaseId) : null;
      const wsAuthUrl = await issueTicket(userId, room.roomId, room.wsUrl);
      log.debug({ roomId: room.roomId, userId, phase: room.phase }, "ws ticket issued");
      return res.status(200).json({ roomId: room.roomId, wsAuthUrl, ...(release?{releaseId:room.releaseId,release}:{}) });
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
        throw new AppError(Errors.COMMAND_REQUEST_NOT_FOUND, { requestId: req.params.requestId });
      }
      return commandResponse(res, result);
    } catch (error) {
      return errorResponse(res, error);
    }
  });

  return router;
}

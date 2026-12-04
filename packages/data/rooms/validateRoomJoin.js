// packages/data/rooms/validateRoomJoin.js
//
// Shared join-validation used by:
//   1. apps/api/src/routes/rooms.js  – POST /api/rooms/:roomId/ticket  (production)
//   2. packages/dev-kit/src/devApi   – POST /api/rooms/:roomId/ticket  (dev-kit)
//
// Option (b) from the WP4 design review: both callers read the room from their
// own store (Redis or MemoryRoomStore) and pass the plain room object here.
// The rules are in one place; neither side owns them.
//
// Throws AppError with the correct platform code; callers catch and return via errorResponse / their own handler.

import { AppError, Errors } from "@game-portal/errors";

/**
 * Validate that `userId` may receive a ws ticket for `room`.
 *
 * Covers:
 *   - Room must exist (caller must fetch it; ROOM_NOT_FOUND is thrown by the store).
 *   - A player who explicitly left a running match cannot rejoin (E2004).
 *   - A player already in the room (by any other status) is a valid rejoin.
 *   - A new player may join a waiting room that still has capacity (E2002 when full).
 *   - A running (PLAYING) room does not accept brand-new players (E2003).
 *
 * @param {object} room - Plain room object from roomStateRepo / MemoryRoomStore.
 *   Expected shape: { roomId, phase, host, players: [{ playerId, connectionStatus }], maxPlayer, wsUrl }
 * @param {string} userId
 */
export function validateRoomJoin(room, userId) {
  const player = room.players.find((p) => p.playerId === userId);

  // A player who voluntarily left a running match can never rejoin.
  if (player?.connectionStatus === "left") {
    throw new AppError(Errors.PLAYER_LEFT_MATCH, { roomId: room.roomId, userId });
  }

  // joinable: returning player in either phase, or new player in a waiting room with capacity
  const joinable =
    (room.phase === "waiting" && (player || room.players.length < room.maxPlayer)) ||
    (room.phase === "PLAYING" && player);

  if (!joinable) {
    throw new AppError(
      room.phase === "waiting" ? Errors.ROOM_FULL : Errors.ROOM_NOT_JOINABLE,
      { roomId: room.roomId, userId, phase: room.phase },
    );
  }
}

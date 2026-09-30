import { z } from "zod";

// ============================================================
// GAME-SERVER -> CLIENT MESSAGES (the websocket / webrtc protocol)
//
// schema.js describes the game <-> shell protocol (ConsoleSDK). This file describes what the
// game-server (apps/game-server) sends to the shell over its socket, { type, data }, so the
// shell can validate before translating it into the SDK's events and responses.
// Objects are passthrough: a field the server adds later does not break older shells.
// ============================================================

const ts = z.number(); // unix ms
const code = z.string().regex(/^E\d{4}$/); // packages/errors/errorCatalog.js

export const ServerRoomPlayerSchema = z
  .object({
    playerId: z.string(),
    isHost: z.boolean().optional(),
    joinedAt: z.number().optional(),
    connectionStatus: z.string().optional(), // connected | soft_ghost | hard_ghost | left
  })
  .passthrough();

export const ServerRoomSchema = z
  .object({
    roomId: z.string(),
    phase: z.enum(["waiting", "PLAYING", "ENDED", "CLOSED"]),
    gameId: z.string(),
    gameVersion: z.string().nullable().optional(),
    maxPlayer: z.number().int().positive(),
    minPlayer: z.number().int().positive(),
    players: z.array(ServerRoomPlayerSchema),
    isPrivate: z.boolean().optional(),
    host: z.string().nullable(),
    gameStartedAt: z.number().nullable().optional(),
  })
  .passthrough();

export const ServerMessageSchemas = {
  // connection
  HANDSHAKE_COMPLETE: z.object({ reassumptionToken: z.string().min(1) }).passthrough(),
  ERROR: z.object({ code }).passthrough(),

  // room
  ROOM_JOINED: z.object({ roomId: z.string(), room: ServerRoomSchema, timestamp: ts }).passthrough(),
  ROOM_PLAYER_JOINED: z.object({ roomId: z.string(), userId: z.string(), room: ServerRoomSchema, timestamp: ts }).passthrough(),
  ROOM_PLAYER_LEFT: z.object({ roomId: z.string(), userId: z.string(), timestamp: ts }).passthrough(),
  ROOM_PLAYER_KICKED: z
    .object({ roomId: z.string(), userId: z.string(), reason: z.string().nullable(), timestamp: ts })
    .passthrough(),
  ROOM_CLOSED: z
    .object({ roomId: z.string(), reason: z.enum(["host_left", "deleted_by_host"]).or(z.string()), timestamp: ts })
    .passthrough(),

  // match
  MATCH_JOINED: z
    .object({
      matchId: z.string(),
      roomCode: z.string(),
      gameId: z.string(),
      playerIds: z.array(z.string()).min(1),
      startedAt: z.number().nullable(),
    })
    .passthrough(),
  MATCH_STATE_UPDATE: z
    .object({
      matchId: z.string(),
      sequence: z.number().int().nonnegative(), // the room's state version
      gameState: z.unknown(),
      events: z.array(z.object({ type: z.string(), data: z.unknown() }).passthrough()).optional(),
      snapshot: z.boolean().optional(), // true: replace, do not merge (reconnect, GET_MATCH, restore)
      timestamp: ts,
    })
    .passthrough(),
  ACTION_RESULT: z.discriminatedUnion("accepted", [
    z.object({ accepted: z.literal(true), sequence: z.number().int().nonnegative(), actionId: z.string().optional() }).passthrough(),
    z
      .object({
        accepted: z.literal(false),
        sequence: z.number().int().nonnegative(),
        actionId: z.string().optional(),
        errorCode: code,
        reason: z.string().optional(), // the game's own text (E3007)
      })
      .passthrough(),
  ]),
  MATCH_ENDED: z
    .object({
      matchId: z.string(),
      reason: z.enum(["completed", "forfeit", "server_error"]).or(z.string()),
      result: z.unknown(),
      endedAt: ts,
    })
    .passthrough(),
  MATCH_LEFT: z.object({ matchId: z.string(), reason: z.string(), timestamp: ts }).passthrough(),

  // players in a running match
  PLAYER_LEFT: z.object({ roomId: z.string(), userId: z.string(), reason: z.string(), timestamp: ts }).passthrough(),
  PLAYER_CONNECTION_LOST: z.object({ roomId: z.string(), userId: z.string(), timestamp: ts }).passthrough(),
  PLAYER_CONNECTION_RESTORED: z.object({ roomId: z.string(), userId: z.string(), timestamp: ts }).passthrough(),

  // worker restart (a running match is being restored)
  LOADING: z.object({ matchId: z.string(), reason: z.string(), timestamp: ts }).passthrough(),
  LOADED: z.object({ matchId: z.string(), timestamp: ts }).passthrough(),
};

/**
 * Validates one message from the game-server.
 * @returns {{ valid: true, type: string, data: object } | { valid: false, type: string|null, error: string }}
 * Unknown types (eg. RTC_* signaling handled by the sdk) come back as valid with the raw data.
 */
export function parseServerMessage(message) {
  const type = message?.type;
  if (typeof type !== "string") return { valid: false, type: null, error: "message without a type" };
  const schema = ServerMessageSchemas[type];
  if (!schema) return { valid: true, type, data: message.data };
  const result = schema.safeParse(message.data);
  if (result.success) return { valid: true, type, data: result.data };
  return {
    valid: false,
    type,
    error: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", "),
  };
}

// ============================================================
// SHELL <-> GAME FRAME: the launch parameters the shell puts in the game's iframe url
// (read by ConsoleSDK: frameId, token, roomCode) and what the shell needs to know about
// a game to host it.
// ============================================================

export const FrameLaunchSchema = z.object({
  frameId: z.string().uuid(),
  token: z.string().min(16), // single-frame secret: the HANDSHAKE must echo it
  roomCode: z.string().nullable(),
});

export const HostedGameSchema = z.object({
  gameId: z.string().uuid(), // the game-server catalog id (manifest.json)
  name: z.string().min(1),
  url: z.string().url(), // where the game's client is served (loaded in the iframe)
  minPlayers: z.number().int().positive(),
  maxPlayers: z.number().int().positive(),
});

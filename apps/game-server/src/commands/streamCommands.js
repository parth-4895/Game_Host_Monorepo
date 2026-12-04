import { z } from "zod";

// commands the api server sends to the game-server through the redis stream:
// room operations the game-server must know about that are not gameplay (SEND_ACTION)
//
// to enable a command: add it here + add its handler in RoomCommandHandler.js
//
//   scope    - "any": any game-server machine can run it (read from the shared stream)
//              "room": only the machine holding the room (read from that machine's stream)
//   phases   - room phases in which it is accepted (scope "room" only)
//   hostOnly - only the room host may send it (scope "room" only)
//   schema   - zod schema of the payload
export const STREAM_COMMANDS = {
  CREATE_ROOM: {
    scope: "any",
    schema: z.object({
      gameId: z.string().min(1),
      expectedReleaseId: z.string().uuid().optional(),
      settings: z
        .object({
          maxPlayer: z.number().int().positive().optional(),
          minPlayer: z.number().int().positive().optional(),
        })
        .optional(),
    }),
  },
  LEAVE_ROOM: {
    // in a running match the seat is marked left (no reconnect), the game decides the rest
    scope: "room",
    phases: ["waiting", "PLAYING", "ENDED"],
    hostOnly: false,
    schema: z.object({}),
  },
  KICK_PLAYER: {
    scope: "room",
    phases: ["waiting"],
    hostOnly: true,
    schema: z.object({
      targetUserId: z.string().min(1),
      reason: z.string().max(200).optional(),
    }),
  },
  DELETE_ROOM: {
    scope: "room",
    phases: ["waiting", "ENDED"],
    hostOnly: true,
    schema: z.object({}),
  },
};

import { z } from "zod";

export const BusKind = {
  // main -> worker
  ASSIGN_ROOM: "ASSIGN_ROOM",
  ACTION: "ACTION",
  PLAYER_STATUS: "PLAYER_STATUS",
  GET_SNAPSHOT: "GET_SNAPSHOT",
  END_ROOM: "END_ROOM",
  // worker -> main
  ACTION_RESULT: "ACTION_RESULT",
  ROOM_EVENTS: "ROOM_EVENTS",
  SNAPSHOT: "SNAPSHOT",
  MATCH_ENDED: "MATCH_ENDED",
  WORKER_READY: "WORKER_READY",
  HEARTBEAT: "HEARTBEAT",
  // replies to a request, both directions
  ACK: "ACK",
  NACK: "NACK",
};

// payload of ASSIGN_ROOM (main -> worker)
export const AssignRoomPayload = z.object({
  gameId: z.string().min(1),
  version: z.string().optional(), // latest version when missing
  releaseId: z.string().uuid().optional(),
  playerIds: z.array(z.string().min(1)).min(1),
  settings: z.record(z.string(), z.unknown()).optional(),
  restore: z.boolean().optional(), // rebuild from the saved snapshot (worker restart)
});

// payload of ACTION (main -> worker), the already validated SEND_ACTION data
export const ActionPayload = z.object({
  actionId: z.string().min(1),
  sequence: z.number().int().nonnegative(),
  payload: z.unknown(),
});

// payload of PLAYER_STATUS (main -> worker), soft ghost is never sent (the game is not told)
export const PlayerStatusPayload = z.object({
  status: z.enum(["hard_ghost", "reconnected", "left"]),
});

// the envelope of every bus message, payloads per kind are validated by their handlers
export const BusMessageSchema = z.object({
  kind: z.enum(Object.values(BusKind)),
  source: z.string().min(1),
  ts: z.number(),
  roomId: z.string().optional(),
  userId: z.string().optional(),
  correlationId: z.string().optional(),
  replyTo: z.string().optional(),
  seq: z.number().int().nonnegative().optional(),
  stateVersion: z.number().int().nonnegative().optional(),
  payload: z.unknown().optional(),
});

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

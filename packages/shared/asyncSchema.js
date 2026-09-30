import { z } from "zod";
import { PlayerProfileSchema, maxKbLimit } from "./schema.js";

// ============================================================
// Async (turn-by-turn) games: console-sdk-async <-> shell-async.
// The shell forwards these to the API's /api/async-games routes.
// ============================================================

/**
 * One async match as the game sees it. `state` is game-defined; the platform
 * stores it without looking inside.
 */
export const AsyncGameStateSchema = z.object({
  matchId: z.string(),
  gameId: z.string(),
  status: z.enum(["active", "completed"]),
  playerIds: z.array(z.string()),
  resignedIds: z.array(z.string()),
  currentTurnUserId: z.string().nullable(), // null once completed
  winnerIds: z.array(z.string()),
  state: z.unknown(),
  /** Bumped by every accepted move. Send it back as expectedVersion. */
  version: z.number().int().nonnegative(),
  moveCount: z.number().int().nonnegative(),
  createdAt: z.number(), // unix ms
  updatedAt: z.number(), // unix ms
});

export const AsyncGameSummarySchema = AsyncGameStateSchema.omit({ state: true });

export const AsyncCommandSchemas = {
  HANDSHAKE: z.object({
    v: z.number().int().positive(),
    frameId: z.string().uuid(),
    clientId: z.string().min(1), // the game id
    sdkVersion: z.string(),
  }),

  LOAD_ACTIVE_GAMES: z.object({}),

  LOAD_GAME_STATE: z.object({
    matchId: z.string().min(1),
  }),

  CREATE_GAME: z.object({
    opponentIds: z.array(z.string().min(1)).min(1).max(7),
    initialState: maxKbLimit(50).optional(),
  }),

  SUBMIT_MOVE: z.object({
    matchId: z.string().min(1),
    move: maxKbLimit(10),
    /** The version the move was made against; a mismatch is STALE_STATE. */
    expectedVersion: z.number().int().nonnegative(),
    /**
     * The game's state after this move. Until server-side move rules exist
     * for a game, the client computes it and the server stores it as-is.
     */
    nextState: maxKbLimit(50).optional(),
  }),

  RESIGN: z.object({
    matchId: z.string().min(1),
  }),
};

export const AsyncResponseSchemas = {
  LOAD_ACTIVE_GAMES: z.object({
    games: z.array(AsyncGameSummarySchema),
  }),
  LOAD_GAME_STATE: AsyncGameStateSchema,
  CREATE_GAME: AsyncGameStateSchema,
  SUBMIT_MOVE: AsyncGameStateSchema,
  RESIGN: AsyncGameStateSchema,
};

export const AsyncEventSchemas = {
  READY: z.object({
    player: PlayerProfileSchema,
    serverTime: z.number(),
    sdkVersion: z.string(),
  }),
  GAME_STATE_UPDATE: AsyncGameStateSchema,
};

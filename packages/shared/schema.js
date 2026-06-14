// schemas.js
// ---------------------------------------------------------
// DESIGN PRINCIPLE: Two-Layer Validation
//
// Layer 1 (SDK-owned): Envelope schemas — the protocol wrapper
//   your SDK guarantees: who, what event, when, which room.
//   These are STRICT. Unknown fields are stripped (z.object strips by default).
//
// Layer 2 (Developer-owned): Payload schemas — the game-specific data
//   The SDK exposes `createGameValidator()` as an escape hatch.
//   Developers pass their own Zod schema; we validate the envelope,
//   they validate the content. Neither side bleeds into the other.
//
// This mirrors the exact pattern Discord's embedded-app-sdk uses:
// they validate the RPC frame, not the game state inside it.
// ---------------------------------------------------------
 
import { z } from "zod";
 
// ─────────────────────────────────────────────
// 0. UTILITIES
// ─────────────────────────────────────────────
 
/**
 * Byte-size guard using z.unknown() + .refine().
 * WHY: Zod validates shape, not memory. Size limits are a transport concern,
 * not a type concern, so they live in .refine() — an escape valve for
 * constraints that can't be expressed in types alone.
 *
 * @param {number} limitKb - Max allowed size in kilobytes
 */
export function maxKbLimit(limitKb) {
  return z.unknown().refine(
    (val) => {
      try {
        return new Blob([JSON.stringify(val)]).size <= limitKb * 1024;
      } catch {
        return false; // Non-serialisable values fail immediately
      }
    },
    { message: `Payload exceeds ${limitKb}KB limit` }
  );
}
 
/**
 * Shared timestamp field used across all event schemas.
 * Always a Unix epoch in milliseconds — the lingua franca of distributed systems.
 */
const timestamp = z.number().int().positive();
 
// ─────────────────────────────────────────────
// 1. SHARED SUB-SCHEMAS
// These are building blocks composed into larger schemas below.
// WHY: DRY principle — PlayerProfileSchema is used in 4+ dispatch schemas.
// A single source of truth means fixing a bug here fixes it everywhere.
// ─────────────────────────────────────────────
 
export const PlayerProfileSchema = z.object({
  userId: z.string().min(1),
  displayName: z.string().min(1).max(32),
  isGuest: z.boolean(),
  avatarUrl: z.string().url().nullable(),
  level: z.number().int().nonnegative(),
  equippedCosmetics: maxKbLimit(5),
  gameData: maxKbLimit(5),
});
 
// ─────────────────────────────────────────────
// 2. COMMAND SCHEMAS (Game → Shell)
// These are the messages your game iframe sends TO the SDK shell.
// Strict validation here prevents malformed commands from ever
// reaching your server — fail fast at the boundary.
// ─────────────────────────────────────────────
 
export const CommandSchemas = {
  // --- Auth / Session ---
  // NOTE: HANDSHAKE is intentionally NOT here.
  // It's an Opcode=0 connection-level message, not a Command.
  // Mixing protocol and application layers is a category error.
  // See: how TCP's SYN handshake is separate from HTTP verbs.
 
  GET_USER: z.object({}),
 
  ENERGY_STATUS: z.object({}),
 
  // --- Lobby ---
  JOIN_LOBBY: z.object({}),
 
  LEAVE_LOBBY: z.object({}),
 
  GET_LOBBY_STATE: z.object({}),
 
  // --- Matchmaking ---
  START_MATCHMAKING: z.object({
    // Optional preferences the matchmaker can use
    preferredRegion: z.string().optional(),
    skillRating: z.number().optional(),
  }),
 
  CANCEL_MATCHMAKING: z.object({}),
 
  // --- Rooms ---
  CREATE_ROOM: z.object({
    isPrivate: z.boolean(),
    maxPlayers: z.number().int().min(2).max(64).optional(),
    settings: maxKbLimit(5),
  }),
 
  JOIN_ROOM: z.object({
    roomCode: z.string().min(4).max(16),
  }),
 
  LEAVE_ROOM: z.object({}),
 
  GET_ROOM_STATE: z.object({}),
 
  KICK_PLAYER: z.object({
    targetUserId: z.string().min(1),
    reason: z.string().max(256).optional(),
  }),
 
  START_MATCH: z.object({
    // Hosts can pass optional bootstrap config for the match
    matchConfig: maxKbLimit(5),
  }),
 
  // --- Match ---
  JOIN_MATCH: z.object({
    matchId: z.string().min(1),
  }),
 
  LEAVE_MATCH: z.object({}),
 
  GET_MATCH: z.object({}),
 
  // --- Gameplay ---
  // WHY z.unknown() for payload: this is the key architectural decision.
  // The SDK cannot know whether this is a chess move, a poker bet, or
  // a shooter's aim vector. It validates the envelope; game code validates
  // the payload via createGameValidator() below.
  SEND_ACTION: z.object({
    actionId: z.string().min(1),
    sequence: z.number().int().nonneg(), // For deduplication / ordering
    payload: maxKbLimit(10),
  }),
 
  // --- Ads ---
  SHOW_AD_BREAK: z.object({
    adType: z.enum(["interstitial", "rewarded"]).optional(),
  }),
 
  CLOSE_AD: z.object({}),
 
  // --- Purchases ---
  PURCHASE_ITEM: z.object({
    itemId: z.string().min(1),
    quantity: z.number().int().positive().default(1),
    // Idempotency key — prevents double-charges on network retry
    idempotencyKey: z.string().uuid(),
  }),
};
 
// ─────────────────────────────────────────────
// 3. DISPATCH SCHEMAS (Shell → Game)
// These are events your SDK shell pushes DOWN into the game iframe.
// The game subscribes to these via sdk.on(PlatformEvent.X, handler).
// ─────────────────────────────────────────────
 
export const DispatchSchemas = {
  // --- Lifecycle ---
  READY: z.object({
    sdkVersion: z.string(),
    user: PlayerProfileSchema,
    sessionId: z.string(),
    timestamp,
  }),
 
  RECONNECTING: z.object({ timestamp }),
 
  RECONNECTED: z.object({
    sessionId: z.string(),
    timestamp,
  }),
 
  DISCONNECTED: z.object({
    reason: z.string().optional(),
    code: z.number().int().optional(),
    timestamp,
  }),
 
  LOADING: z.object({ timestamp }),
 
  LOADED: z.object({ timestamp }),
 
  ON_TAB_CHANGE: z.object({
    isVisible: z.boolean(),
    timestamp,
  }),
 
  ON_WINDOW_CHANGE: z.object({
    hasFocus: z.boolean(),
    timestamp,
  }),
 
  // --- Lobby ---
  LOBBY_JOINED: z.object({
    lobbyId: z.string(),
    players: z.array(PlayerProfileSchema),
    timestamp,
  }),
 
  LOBBY_STATE_UPDATE: z.object({
    // The shell tells the SDK which public room the user is in
    publicRoomId: z.string().nullable(),
    players: z.array(PlayerProfileSchema),
    timestamp,
  }),
 
  FRIEND_JOINED: z.object({
    player: PlayerProfileSchema,
    timestamp,
  }),
 
  // --- Rooms ---
  ROOM_CREATED: z.object({
    roomId: z.string(),
    roomCode: z.string(),
    isPrivate: z.boolean(),
    settings: maxKbLimit(5),
    timestamp,
  }),
 
  ROOM_JOINED: z.object({
    roomId: z.string(),
    roomCode: z.string(),
    hostId: z.string(),
    players: z.array(PlayerProfileSchema),
    settings: maxKbLimit(5),
    timestamp,
  }),
 
  ROOM_STATE_UPDATE: z.object({
    roomId: z.string(),
    hostId: z.string(),
    players: z.array(PlayerProfileSchema),
    settings: maxKbLimit(5),
    timestamp,
  }),
 
  ROOM_PLAYER_JOINED: z.object({
    roomId: z.string(),
    player: PlayerProfileSchema,
    timestamp,
  }),
 
  ROOM_PLAYER_LEFT: z.object({
    roomId: z.string(),
    userId: z.string(),
    timestamp,
  }),
 
  ROOM_PLAYER_KICKED: z.object({
    roomId: z.string(),
    userId: z.string(),
    kickedBy: z.string(),
    reason: z.string().optional(),
    timestamp,
  }),
 
  ROOM_CLOSED: z.object({
    roomId: z.string(),
    reason: z.enum(["host_left", "inactivity", "server_shutdown"]).optional(),
    timestamp,
  }),
 
  // --- Players ---
  PLAYER_JOINED: z.object({
    player: PlayerProfileSchema,
    timestamp,
  }),
 
  PLAYER_LEFT: z.object({
    userId: z.string(),
    reason: z.enum(["disconnect", "kicked", "left"]),
    timestamp,
  }),
 
  // --- Match ---
  MATCH_JOINED: z.object({
    matchId: z.string(),
    players: z.array(PlayerProfileSchema),
    timestamp,
  }),
 
  MATCH_ENDED: z.object({
    matchId: z.string(),
    winnerId: z.string().nullable(),
    // Reason for ending — important for client-side UX logic
    reason: z.enum(["completed", "forfeit", "timeout", "server_error"]),
    timestamp,
  }),
 
  // --- Gameplay ---
  // WHY z.unknown() here: Same boundary principle as SEND_ACTION.
  // The game state for a card game is wildly different from an FPS.
  // SDK validates the envelope (matchId, sequence); game validates body.
  MATCH_STATE_UPDATE: z.object({
    matchId: z.string(),
    sequence: z.number().int().nonneg(), // Monotonically increasing — drop out-of-order updates
    gameState: maxKbLimit(50),
    timestamp,
  }),
 
  GAME_EVENT: z.object({
    eventType: z.string().min(1), // Game-defined event type string
    sequence: z.number().int().nonneg(),
    payload: maxKbLimit(10),
    timestamp,
  }),
 
  // --- Ads ---
  // WHY discriminatedUnion: forces callers to handle all cases.
  // Without this, you get `if (status === 'success')` everywhere,
  // and the `errorCode` field silently disappears on failed purchases.
  // With it, TypeScript narrows the type based on `status`.
  PURCHASE_STATUS: z.discriminatedUnion("status", [
    z.object({
      itemId: z.string(),
      status: z.literal("success"),
      newBalance: z.number().nonneg(),
      idempotencyKey: z.string().uuid(),
      timestamp,
    }),
    z.object({
      itemId: z.string(),
      status: z.literal("failed"),
      newBalance: z.null(),
      errorCode: z.string(), // Required on failure, absent on success
      idempotencyKey: z.string().uuid(),
      timestamp,
    }),
    z.object({
      itemId: z.string(),
      status: z.literal("pending"),
      newBalance: z.null(),
      idempotencyKey: z.string().uuid(),
      timestamp,
    }),
  ]),
};
 
// ─────────────────────────────────────────────
// 4. HANDSHAKE SCHEMA (Connection-level, not a Command)
// Kept separate because it operates at Opcode=0 (protocol layer),
// not at the application command layer.
// Think: TCP handshake vs HTTP request — different layers, different schemas.
// ─────────────────────────────────────────────
 
export const HandshakeSchema = z.object({
  v: z.literal(1), // Protocol version — bump this for breaking changes
  token: z.string().min(1),
  frameId: z.string().uuid(),
  roomCode: z.string().nullable(),
  clientId: z.string().min(1),
});
 
// ─────────────────────────────────────────────
// 5. THE DEVELOPER ESCAPE HATCH
//
// PATTERN: Higher-Order Function (a function that returns a function).
// WHY: We can't know a game's payload shape at SDK definition time.
// Instead of forcing developers to register their game with us (rigid),
// we give them a factory that binds their schema to our validate() pipeline.
//
// The developer defines their schema, we define the protocol.
// Neither owns the other. This is the Open/Closed Principle in practice:
// open for extension (any game type), closed for modification (SDK core unchanged).
//
// USAGE IN GAME CODE:
//
//   import { createGameValidator } from '@yourconsole/sdk/schemas';
//   import { z } from 'zod';
//
//   const ChessActionSchema = z.object({
//     from: z.string().regex(/^[a-h][1-8]$/),
//     to: z.string().regex(/^[a-h][1-8]$/),
//     promotion: z.enum(['q', 'r', 'b', 'n']).optional(),
//   });
//
//   const validateChessAction = createGameValidator(ChessActionSchema);
//
//   sdk.on(PlatformEvent.GAME_EVENT, (event) => {
//     const result = validateChessAction(event.payload);
//     if (!result.valid) {
//       console.error('Invalid chess action:', result.error);
//       return;
//     }
//     applyMove(result.data); // result.data is fully typed!
//   });
//
// ─────────────────────────────────────────────
 
/**
 * Creates a reusable payload validator from any Zod schema.
 * Returns a function — not the result — so the schema is compiled once
 * and the returned validator can be called many times cheaply.
 *
 * @template T - The Zod schema type (inferred automatically)
 * @param {z.ZodType<T>} schema - Any Zod schema the developer defines
 * @returns {(data: unknown) => ValidationResult<T>}
 */
export function createGameValidator(schema) {
  // The returned function closes over `schema` — this is a closure.
  // The schema is parsed once at setup time; validation is O(1) per call.
  return function validateGamePayload(data) {
    const result = schema.safeParse(data);
 
    if (result.success) {
      return {
        valid: true,
        data: result.data, // Fully typed output — TypeScript loves this
        error: null,
      };
    }
 
    const error = result.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join(" | ");
 
    return { valid: false, data: null, error };
  };
}
 
// ─────────────────────────────────────────────
// 6. SDK-INTERNAL VALIDATOR
// Used internally by the SDK to validate Commands and Dispatches.
// This is NOT exposed to game developers — it's the SDK's own
// boundary check before any message is processed or forwarded.
// ─────────────────────────────────────────────
 
/**
 * @param {"command" | "dispatch"} layer - Which schema map to check against
 * @param {string} eventType - The Command or PlatformEvent key
 * @param {unknown} data - Raw data from postMessage
 */
export function validateEnvelope(layer, eventType, data) {
  const schemaMap =
    layer === "command" ? CommandSchemas : DispatchSchemas;
 
  const schema = schemaMap[eventType];
 
  if (!schema) {
    return {
      valid: false,
      data: null,
      error: `Unknown ${layer} type: "${eventType}". Is it defined in constants.js?`,
    };
  }
 
  const result = schema.safeParse(data);
 
  if (result.success) {
    return { valid: true, data: result.data, error: null };
  }
 
  const error = result.error.issues
    .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
    .join(" | ");
 
  return { valid: false, data: null, error };
}
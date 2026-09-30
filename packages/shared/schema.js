import { z } from "zod";

// ============================================================
// SECTION 1: SHARED SUB-SCHEMAS
// These are reused across multiple command/event schemas.
// ============================================================

/**
 * Validates that a value, when serialized to JSON, does not
 * exceed a given size in kilobytes. The SDK validates the
 * envelope only — the *content* of the payload is unknown
 * until the developer provides their own schema via
 * createPayloadValidator().
 */
export const maxKbLimit = (kb) =>
  z.unknown().refine(
    (val) => {
      try {
        return JSON.stringify(val).length <= kb * 1024;
      } catch {
        return false;
      }
    },
    { message: `Value exceeds ${kb}KB limit` },
  );

/**
 * The universal player profile. Shared across room, lobby,
 * and match events so any event carrying a player is
 * guaranteed to have this shape.
 */
export const PlayerProfileSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  isGuest: z.boolean(),
  avatarUrl: z.string().url().nullable(),
  level: z.number().int().nonnegative(),
  equippedCosmetics: maxKbLimit(5),
  gameData: maxKbLimit(5),
});

// export const PlayerProfileSchema = z.object({
//   userId: z.string(),
//   displayName: z.string(),
//   isGuest: z.boolean(),
//   avatarUrl: z.string().url().nullable(),
//   level: z.number().int().nonnegative(),
// });

// export const PlayerGameProfileschema = PlayerProfileSchema.extend({
//   equippedCosmetics: maxKbLimit(5),
//   gameData: maxKbLimit(5),
// });

/**
 * Minimal player reference used in events where only identity
 * matters (e.g. PLAYER_LEFT) and the full profile is not
 * needed.
 */
export const PlayerRefSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
});

/**
 * Room settings are game-defined. The SDK validates the
 * envelope size only.
 */
const RoomSettingsSchema = maxKbLimit(5);

// ============================================================
// SECTION 2: COMMAND SCHEMAS  (Game → Shell)
// These validate messages sent FROM the game TO your platform.
// ============================================================

export const CommandSchemas = {
  /**
   * Sent once at connection time. Not a game command —
   * treated as a connection-level handshake by the SDK.
   */
  HANDSHAKE: z.object({
    v: z.number().int().positive(),
    // No auth token: games never hold the player's credentials. The shell
    // makes every backend call itself with the login it shares with apps/web.
    frameId: z.string().uuid(),
    // Per-frame launch secret (not a login): a shell that puts `token` on the
    // iframe URL (FrameLaunchSchema) only accepts a HANDSHAKE echoing it back.
    token: z.string().min(1).optional(),
    clientId: z.string().min(1),  // this is the game id
    roomCode: z.string().nullable(),
    sdkVersion: z.string(),
  }),

  // ── User ─────────────────────────────────────────────────
  GET_USER: z.object({}),

  // ── Energy ───────────────────────────────────────────────
  ENERGY_STATUS: z.object({}),

  // ── Lobby ────────────────────────────────────────────────
  JOIN_LOBBY: z.object({}),

  LEAVE_LOBBY: z.object({}),

  GET_LOBBY_STATE: z.object({}),

  // ── Matchmaking ──────────────────────────────────────────
  START_MATCHMAKING: z.object({
    /**
     * Optional game-defined criteria (skill rating,
     * region, mode, etc.). SDK validates size only.
     */
    criteria: maxKbLimit(2).optional(),
  }),

  CANCEL_MATCHMAKING: z.object({}),

  // ── Rooms ────────────────────────────────────────────────
  CREATE_ROOM: z.object({
    isPrivate: z.boolean(),
    maxPlayers: z.number().int().positive().max(100),
    settings: RoomSettingsSchema.optional(),
  }),

  JOIN_ROOM: z.object({
    roomCode: z.string().min(1),
  }),

  LEAVE_ROOM: z.object({}),

  GET_ROOM_STATE: z.object({}),

  KICK_PLAYER: z.object({
    targetUserId: z.string().min(1),
    reason: z.string().max(200).optional(),
  }),

  START_MATCH: z.object({
    /**
     * Game-defined match config (map, ruleset, etc.).
     * SDK validates size only.
     */
    config: maxKbLimit(5).optional(),
  }),

  // ── Match ────────────────────────────────────────────────
  JOIN_MATCH: z.object({
    matchId: z.string().min(1),
  }),

  LEAVE_MATCH: z.object({}),

  GET_MATCH: z.object({}),

  // ── Gameplay ─────────────────────────────────────────────
  /**
   * The SDK validates the envelope (actionId + size).
   * The developer validates the payload shape using
   * createPayloadValidator() in their game code.
   */
  SEND_ACTION: z.object({
    actionId: z.string().min(1),
    sequence: z.number().int().nonnegative(),
    payload: maxKbLimit(10),
  }),

  // ── Ads ──────────────────────────────────────────────────
  SHOW_AD_BREAK: z.object({
    adType: z.enum(["rewarded", "interstitial"]),
  }),

  CLOSE_AD: z.object({}),

  // ── Purchases ────────────────────────────────────────────
  PURCHASE_ITEM: z.object({
    itemId: z.string().min(1),
    /**
     * Optional idempotency key so the server can safely
     * deduplicate retried purchase requests.
     */
    idempotencyKey: z.string().uuid().optional(),
  }),

  // Invite a friend into the room the player is currently in.
  SEND_INVITE: z.object({
    friendUserId: z.string().min(1),
  }),

  // ── Connection (shell -> game-server, not sent by games) ─
  /** The shell's page went to the background / came back (mobile): soft ghost at once. */
  CLIENT_SUSPENDED: z.object({}),
  CLIENT_RESUMED: z.object({}),

  // ── Singleplayer sessions ────────────────────────────────
  START_SESSION: z.object({}),

  END_SESSION: z.object({
    completed: z.boolean(),
    /** Final score for this run; omit when the run shouldn't be ranked. */
    score: z.number().finite().optional(),
    metadata: maxKbLimit(4).optional(),
  }),
};

/**
 * Every Opcode.FRAME message a game sends to the shell.
 * frameId tells the shell which session (iframe) the command belongs to.
 */
export const FrameMessageSchema = z.object({
  cmd: z.string().min(1),
  args: z.unknown().optional(),
  nonce: z.string().min(1),
  frameId: z.string().uuid(),
});

// ============================================================
// SECTION 3: RESPONSE SCHEMAS  (Shell → Game, in reply to a command)
// These validate the direct reply your platform sends back
// after a command is processed.
// ============================================================

export const ResponseSchemas = {

  SEND_INVITE: z.object({
    success: z.boolean(),
    inviteId: z.string().optional(),
  }),

  START_SESSION: z.object({
    sessionId: z.string(),
    startedAt: z.number(), // unix ms, server clock
  }),

  END_SESSION: z.object({
    sessionId: z.string(),
    durationMs: z.number().int().nonnegative(), // measured by the server
    /** null when no score was submitted */
    score: z
      .object({
        submissionId: z.string(),
        storedScore: z.number(), // the player's best after this run
        improved: z.boolean(),
      })
      .nullable(),
  }),

  GET_USER: z.object({
    player: PlayerProfileSchema,
  }),

  ENERGY_STATUS: z.object({
    current: z.number().int().nonnegative(),
    max: z.number().int().positive(),
    rechargeRatePerMinute: z.number().nonnegative(),
    nextRechargeAt: z.number().nullable(), // unix ms
    lastEnergyUpdatedAt: z.number().nullable(), // unix ms
  }),

  JOIN_LOBBY: z.object({
    lobbyId: z.string(),
    position: z.number().int().nonnegative(), // queue position
  }),

  LEAVE_LOBBY: z.object({
    success: z.boolean(),
  }),

  GET_LOBBY_STATE: z.object({
    lobbyId: z.string(),
    playersOnline: z.number().int().nonnegative(),
    publicRooms: z.array(
      z.object({
        roomId: z.string(),
        roomCode: z.string(),
        playerCount: z.number().int().nonnegative(),
        maxPlayers: z.number().int().positive(),
        settings: RoomSettingsSchema.optional(),
      }),
    ),
  }),

  START_MATCHMAKING: z.object({
    ticketId: z.string(),
    estimatedWaitSeconds: z.number().nonnegative().nullable(),
  }),

  CANCEL_MATCHMAKING: z.object({
    success: z.boolean(),
  }),

  CREATE_ROOM: z.object({
    roomId: z.string(),
    roomCode: z.string(),
    isPrivate: z.boolean(),
  }),

  JOIN_ROOM: z.object({
    roomId: z.string(),
    roomCode: z.string(),
    hostId: z.string(),
    players: z.array(PlayerProfileSchema),
    settings: RoomSettingsSchema.optional(),
  }),

  LEAVE_ROOM: z.object({
    success: z.boolean(),
  }),

  GET_ROOM_STATE: z.object({
    roomId: z.string(),
    roomCode: z.string(),
    hostId: z.string(),
    players: z.array(PlayerProfileSchema),
    settings: RoomSettingsSchema.optional(),
    matchInProgress: z.boolean(),
  }),

  KICK_PLAYER: z.object({
    success: z.boolean(),
    kickedUserId: z.string(),
  }),

  START_MATCH: z.object({
    matchId: z.string(),
  }),

  JOIN_MATCH: z.object({
    matchId: z.string(),
    players: z.array(PlayerProfileSchema),
    /**
     * Initial game state snapshot. Developer validates
     * the shape using createPayloadValidator().
     */
    initialState: z.unknown(),
  }),

  LEAVE_MATCH: z.object({
    success: z.boolean(),
  }),

  GET_MATCH: z.object({
    matchId: z.string(),
    players: z.array(PlayerProfileSchema),
    /**
     * Current game state snapshot. Developer validates
     * using createPayloadValidator().
     */
    currentState: z.unknown(),
    startedAt: z.number(), // unix ms
  }),

  // SEND_ACTION: z.object({
  //   accepted: z.boolean(),
  //   sequence: z.number().int().nonnegative(),
  //   reason: z.string().optional(), // populated when accepted: false
  // }),

  SEND_ACTION: z.discriminatedUnion("accepted", [
    z.object({
      accepted: z.literal(true),
      sequence: z.number().int().nonnegative(),
    }),
    z.object({
      accepted: z.literal(false),
      sequence: z.number().int().nonnegative(),
      errorCode: z.string().min(1), // game-defined, SDK doesn't care
      reason: z.string().optional(), // human readable, for logging
    }),
  ]),

  SHOW_AD_BREAK: z.object({
    adId: z.string(),
    durationSeconds: z.number().positive(),
  }),

  CLOSE_AD: z.object({
    success: z.boolean(),
    rewarded: z.boolean(),
  }),

  PURCHASE_ITEM: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("success"),
      itemId: z.string(),
      newBalance: z.number().nonnegative(),
      entitlementId: z.string(),
    }),
    z.object({
      status: z.literal("failed"),
      itemId: z.string(),
      newBalance: z.null(),
      errorCode: z.enum([
        "INSUFFICIENT_FUNDS",
        "ITEM_NOT_FOUND",
        "ALREADY_OWNED",
        "SERVER_ERROR",
      ]),
    }),
    z.object({
      status: z.literal("pending"),
      itemId: z.string(),
      newBalance: z.null(),
    }),
  ]),
};

// ============================================================
// SECTION 4: EVENT SCHEMAS  (Shell → Game, server-pushed)
// These validate unsolicited messages pushed from your
// platform to the game without the game asking first.
// ============================================================

export const EventSchemas = {

  INVITE_RECEIVED: z.object({
    inviteId: z.string(),
    fromUser: PlayerRefSchema,
    roomCode: z.string(),
    gameId: z.string(),
    expiresAt: z.number(),   // unix ms — invites should expire
  }),

  READY: z.object({
    sessionId: z.string(),
    player: PlayerProfileSchema,
    serverTime: z.number(), // unix ms — for clock sync
    sdkVersion: z.string(),
  }),

  // ── Players ──────────────────────────────────────────────
  PLAYER_JOINED: z.object({
    player: PlayerProfileSchema,
    timestamp: z.number(),
  }),

  PLAYER_LEFT: z.object({
    player: PlayerRefSchema,
    reason: z.enum(["disconnect", "kicked", "voluntary"]),
    timestamp: z.number(),
  }),

  RECONNECTING: z.object({
    attempt: z.number().int().positive(),
    maxAttempts: z.number().int().positive(),
  }),

  RECONNECTED: z.object({
    sessionId: z.string(),
    serverTime: z.number(),
  }),

  DISCONNECTED: z.object({
    code: z.number().int(),
    reason: z.string(),
    canReconnect: z.boolean(),
  }),

  // ── Lobby ────────────────────────────────────────────────
  LOBBY_JOINED: z.object({
    lobbyId: z.string(),
    playersOnline: z.number().int().nonnegative(),
  }),

  LOBBY_STATE_UPDATE: z.object({
    lobbyId: z.string(),
    /**
     * The public room the user has been assigned to.
     */
    assignedRoomId: z.string().nullable(),
    playersOnline: z.number().int().nonnegative(),
  }),

  FRIEND_JOINED: z.object({
    friend: PlayerRefSchema,
    location: z.enum(["lobby", "room", "match"]),
    locationId: z.string().nullable(),
    timestamp: z.number(),
  }),

  // ── Room ─────────────────────────────────────────────────
  ROOM_CREATED: z.object({
    roomId: z.string(),
    roomCode: z.string(),
    hostId: z.string(),
    timestamp: z.number(),
  }),

  ROOM_JOINED: z.object({
    roomId: z.string(),
    player: PlayerProfileSchema,
    timestamp: z.number(),
  }),

  ROOM_STATE_UPDATE: z.object({
    roomId: z.string(),
    hostId: z.string(),
    players: z.array(PlayerProfileSchema),
    settings: RoomSettingsSchema.optional(),
  }),

  ROOM_PLAYER_JOINED: z.object({
    roomId: z.string(),
    player: PlayerProfileSchema,
    timestamp: z.number(),
  }),

  ROOM_PLAYER_LEFT: z.object({
    roomId: z.string(),
    player: PlayerRefSchema,
    reason: z.enum(["disconnect", "kicked", "voluntary"]),
    newHostId: z.string().nullable(), // set if host transferred
    timestamp: z.number(),
  }),

  ROOM_PLAYER_KICKED: z.object({
    roomId: z.string(),
    kickedPlayer: PlayerRefSchema,
    kickedBy: z.string(), // userId of kicker
    reason: z.string().optional(),
    timestamp: z.number(),
  }),

  ROOM_CLOSED: z.object({
    roomId: z.string(),
    reason: z.enum([
      "host_left",
      "inactivity",
      "match_ended",
      "server_shutdown",
    ]),
    timestamp: z.number(),
  }),

  // ── Match ────────────────────────────────────────────────
  MATCH_JOINED: z.object({
    matchId: z.string(),
    players: z.array(PlayerProfileSchema),
    startedAt: z.number(),
    /**
     * Initial game state — developer validates the shape
     * with createPayloadValidator().
     */
    initialState: z.unknown(),
  }),

  MATCH_ENDED: z.object({
    matchId: z.string(),
    reason: z.enum(["completed", "forfeit", "timeout", "server_error"]),
    /**
     * Final result summary — shape is game-defined.
     * Developer validates with createPayloadValidator().
     */
    result: z.unknown(),
    endedAt: z.number(),
  }),

  // ── Gameplay ─────────────────────────────────────────────
  /**
   * The primary real-time state push from server to game.
   * Developer must validate `gameState` themselves.
   */
  MATCH_STATE_UPDATE: z.object({
    matchId: z.string(),
    sequence: z.number().int().nonnegative(),
    gameState: maxKbLimit(50),
    timestamp: z.number(),
  }),

  GAME_EVENT: z.object({
    matchId: z.string(),
    eventType: z.string(),
    sequence: z.number().int().nonnegative(),
    /**
     * Game-defined event payload.
     * Developer validates with createPayloadValidator().
     */
    payload: maxKbLimit(10),
    timestamp: z.number(),
  }),

  LOADING: z.object({
    reason: z.string(),
  }),

  LOADED: z.object({
    durationMs: z.number().nonnegative(),
  }),

  // ── Purchases ────────────────────────────────────────────
  PURCHASE_STATUS: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("success"),
      itemId: z.string(),
      newBalance: z.number().nonnegative(),
      entitlementId: z.string(),
    }),
    z.object({
      status: z.literal("failed"),
      itemId: z.string(),
      newBalance: z.null(),
      errorCode: z.enum([
        "INSUFFICIENT_FUNDS",
        "ITEM_NOT_FOUND",
        "ALREADY_OWNED",
        "SERVER_ERROR",
      ]),
    }),
    z.object({
      status: z.literal("pending"),
      itemId: z.string(),
      newBalance: z.null(),
    }),
  ]),

  // ── UI / Platform ────────────────────────────────────────
  ON_TAB_CHANGE: z.object({
    previousTab: z.string().nullable(),
    currentTab: z.string(),
    timestamp: z.number(),
  }),

  ON_WINDOW_CHANGE: z.object({
    state: z.enum(["focused", "blurred", "minimized", "restored"]),
    timestamp: z.number(),
  }),
};

// ============================================================
// SECTION 5: THE ENVELOPE
// Every message flowing through the SDK is wrapped in this.
// The SDK validates the envelope. The developer validates
// the payload inside using createPayloadValidator().
// ============================================================

export const EnvelopeSchema = z.object({
  /**
   * Identifies which command/event/response this message is.
   * Must match a key in CommandSchemas, EventSchemas, or
   * ResponseSchemas.
   */
  type: z.string().min(1),

  /**
   * Monotonically increasing counter for ordering and
   * deduplication. Required on all messages.
   */
  sequence: z.number().int().nonnegative(),

  /**
   * Unix timestamp in milliseconds from the sender.
   */
  timestamp: z.number(),

  /**
   * The actual message body. SDK validates this against
   * the relevant schema above. For game-specific sub-fields
   * (gameState, payload, result, etc.), the SDK leaves
   * them as z.unknown() — the developer owns those.
   */
  data: z.unknown(),
});

// ============================================================
// SECTION 6: DEVELOPER-FACING VALIDATION API
// This is the public surface area the game developer uses.
// ============================================================
/**
 * Validates a complete SDK envelope, then optionally validates
 * the inner `data` field against the SDK's own schema for that
 * message type.
 *
 * Returns a structured result rather than throwing, so the
 * developer can decide how to handle failures.
 *
 * @param {string} type - e.g. "SEND_ACTION" or "MATCH_STATE_UPDATE"
 * @param {"command"|"event"|"response"} direction
 * @param {unknown} raw - the raw incoming message
 * @returns {{ valid: boolean, data: unknown | null, error: string | null }}
 */
export function validateMessage(type, direction, raw) {
  // Step 1: validate the envelope itself
  const envelope = EnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    return {
      valid: false,
      data: null,
      error:
        "Malformed envelope: " +
        envelope.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(", "),
    };
  }

  // Step 2: validate data against the SDK schema for this type
  const schemaMap =
    direction === "command"
      ? CommandSchemas
      : direction === "event"
        ? EventSchemas
        : ResponseSchemas;

  const schema = schemaMap[type];
  if (!schema) {
    return {
      valid: false,
      data: null,
      error: `Unknown ${direction} type: "${type}"`,
    };
  }

  const result = schema.safeParse(envelope.data.data);
  if (!result.success) {
    return {
      valid: false,
      data: null,
      error:
        `Schema validation failed for ${type}: ` +
        result.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join(", "),
    };
  }

  return { valid: true, data: result.data, error: null };
}

/**
 * Creates a reusable validator for a game-specific payload
 * that lives inside an SDK message. The developer defines
 * the schema in their own game code and passes it here.
 * The SDK never sees the schema — it just runs it and
 * returns a consistent result shape.
 *
 * Usage in game code:
 *
 *   const validateChessAction = createPayloadValidator(
 *     z.object({
 *       from: z.string().regex(/^[a-h][1-8]$/),
 *       to:   z.string().regex(/^[a-h][1-8]$/),
 *       promotion: z.enum(['queen','rook','bishop','knight']).optional()
 *     })
 *   );
 *
 *   // Later, when a SEND_ACTION arrives:
 *   const result = validateChessAction(message.payload);
 *   if (!result.valid) console.error(result.error);
 *
 * @param {import('zod').ZodTypeAny} schema - any Zod schema
 * @returns {(payload: unknown) => { valid: boolean, data: unknown | null, error: string | null }}
 */
export function createPayloadValidator(schema) {
  return function validatePayload(payload) {
    const result = schema.safeParse(payload);
    if (result.success) {
      return { valid: true, data: result.data, error: null };
    }
    const error = result.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join(", ");
    return { valid: false, data: null, error };
  };
}

/**
 * Composes SDK envelope validation with a developer-supplied
 * payload validator in a single call. Use this when you want
 * to validate both the SDK envelope AND the game payload
 * in one step.
 *
 * Usage in game code:
 *
 *   const validateMatchUpdate = createComposedValidator(
 *     "MATCH_STATE_UPDATE",
 *     "event",
 *     z.object({
 *       board: z.array(z.array(z.string())),
 *       turn: z.enum(["white", "black"]),
 *       moveCount: z.number()
 *     }),
 *     // tell the validator which field inside the SDK message
 *     // holds your game payload
 *     "gameState"
 *   );
 *
 *   const result = validateMatchUpdate(rawMessage);
 *
 * @param {string} type
 * @param {"command"|"event"|"response"} direction
 * @param {import('zod').ZodTypeAny} payloadSchema
 * @param {string} payloadField - the field in the SDK data that holds the game payload
 * @returns {(raw: unknown) => { valid: boolean, data: unknown | null, error: string | null }}
 */
export function createComposedValidator(
  type,
  direction,
  payloadSchema,
  payloadField,
) {
  const validatePayload = createPayloadValidator(payloadSchema);

  return function validate(raw) {
    // First run the SDK-level validation
    const sdkResult = validateMessage(type, direction, raw);
    if (!sdkResult.valid) return sdkResult;

    // Then run the developer's schema against the specific field
    const gamePayload = sdkResult.data?.[payloadField];
    if (gamePayload === undefined) {
      return {
        valid: false,
        data: null,
        error: `Field "${payloadField}" not found in validated ${type} data`,
      };
    }

    const payloadResult = validatePayload(gamePayload);
    if (!payloadResult.valid) {
      return {
        valid: false,
        data: null,
        error: `Game payload invalid in "${payloadField}": ${payloadResult.error}`,
      };
    }

    // Return the full SDK data with the payload field replaced
    // by the typed, validated version
    return {
      valid: true,
      data: { ...sdkResult.data, [payloadField]: payloadResult.data },
      error: null,
    };
  };
}

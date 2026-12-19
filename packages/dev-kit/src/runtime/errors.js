// Clean-room developer-kit error definitions matching the public protocol error codes.

export const ErrorDefs = Object.freeze({
  // Connection & WebSocket
  WS_INVALID_PATH: { code: "E1001", status: 401, message: "WebSocket path must be /ws" },
  WS_TOKEN_MISSING: { code: "E1002", status: 401, message: "Missing ?token= or ?resume= query parameter" },
  WS_TICKET_INVALID: { code: "E1003", status: 401, message: "WebSocket ticket is invalid, expired, or already used" },
  WS_RESUME_TOKEN_INVALID: { code: "E1004", status: 401, message: "Reassumption token is invalid, expired, or revoked" },
  WS_MESSAGE_TOO_LARGE: { code: "E1009", status: 413, message: "WebSocket message exceeds 10 KB" },
  WS_INVALID_JSON: { code: "E1010", status: 400, message: "WebSocket message is not valid JSON" },
  WS_UNSUPPORTED_COMMAND: { code: "E1011", status: 400, message: "Unsupported WebSocket command" },
  WS_INVALID_MESSAGE: { code: "E1012", status: 400, message: "Invalid WebSocket message envelope" },

  // Rooms
  ROOM_NOT_FOUND: { code: "E2001", status: 404, message: "Room not found" },
  ROOM_FULL: { code: "E2002", status: 409, message: "Room is full" },
  ROOM_NOT_JOINABLE: { code: "E2003", status: 409, message: "Room is not joinable" },
  PLAYER_LEFT_MATCH: { code: "E2004", status: 409, message: "Player already left this match" },
  NOT_HOST: { code: "E2005", status: 403, message: "Only the room host may perform this action" },
  WRONG_PHASE: { code: "E2006", status: 409, message: "Not allowed in the room's current phase" },
  NOT_ENOUGH_PLAYERS: { code: "E2007", status: 409, message: "Not enough players to start the match" },
  NOT_IN_ROOM: { code: "E2008", status: 404, message: "User is not in this room" },
  ALREADY_LEFT: { code: "E2009", status: 409, message: "Player already left" },
  CANNOT_KICK_SELF: { code: "E2010", status: 400, message: "Host cannot kick themselves" },
  PLAYER_LIMITS_INVALID: { code: "E2013", status: 422, message: "Player limits outside manifest range" },

  // Matches & Actions
  NOT_IN_MATCH: { code: "E3003", status: 403, message: "Not a player in this match" },
  ACTION_AFTER_LEAVING: { code: "E3004", status: 409, message: "Player already left this match" },
  DUPLICATE_ACTION: { code: "E3005", status: 409, message: "Duplicate or out-of-order action sequence" },
  INVALID_ACTION_PAYLOAD: { code: "E3006", status: 400, message: "Action payload failed actionSchema" },
  INVALID_ACTION: { code: "E3007", status: 422, message: "Action rejected by game plugin" },
  MATCH_NOT_RUNNING: { code: "E3008", status: 409, message: "Match is not running" },
  GAME_ERROR: { code: "E3009", status: 500, message: "Game plugin threw an unexpected error" },
  SNAPSHOT_UNAVAILABLE: { code: "E3010", status: 503, message: "Match snapshot unavailable" },
  ASYNC_MATCH_OVER: { code: "E3011", status: 409, message: "Async match has already ended" },
  ASYNC_STALE_STATE: { code: "E3012", status: 409, message: "Async match state version is stale" },
  ASYNC_NOT_YOUR_TURN: { code: "E3013", status: 403, message: "Not your turn in this async match" },
  ASYNC_NOT_A_PLAYER: { code: "E3014", status: 403, message: "Not a participant in this async match" },

  // Commands & Catalog
  COMMAND_REQUEST_NOT_FOUND: { code: "E5006", status: 404, message: "Command request not found" },
  COMMAND_BAD_REQUEST: { code: "E5008", status: 400, message: "Invalid room command request" },
  GAME_NOT_FOUND: { code: "E6001", status: 422, message: "Game not found in local catalog" },
  PLUGIN_CONTRACT_INVALID: { code: "E6005", status: 500, message: "Plugin violates GamePluginContract" },
  PLUGIN_CONTEXT_FAILED: { code: "E6009", status: 500, message: "Plugin context execution failed" },
  PLUGIN_CONTEXT_DISPOSED: { code: "E6010", status: 500, message: "Plugin context has been disposed" },

  // WebRTC (local dev-kit is WebSocket-only)
  RTC_DISABLED: { code: "E8001", status: 400, message: "WebRTC transport is disabled in local developer kit" },

  // Generic & Dev-kit
  INTERNAL_ERROR: { code: "E9001", status: 500, message: "Internal error" },
  DEVKIT_UNSUPPORTED: { code: "E9101", status: 501, message: "Not supported by local developer kit" },
  DEVKIT_BUILD_FAILED: { code: "E9102", status: 422, message: "Local game could not be built or loaded" },
  DEVKIT_PORT_IN_USE: { code: "E9103", status: 409, message: "Required developer-kit port is unavailable" },
  DEVKIT_UNSUPPORTED_MODEL: { code: "E9104", status: 422, message: "Execution model not supported by developer kit" },
  DEVKIT_CLIENT_MISSING: { code: "E9105", status: 422, message: "Client assets missing" },
  DEVKIT_INVALID_OPTIONS: { code: "E9106", status: 400, message: "Invalid developer-kit options" },
  DEVKIT_RUNTIME_FAILED: { code: "E9107", status: 500, message: "Local runtime failed" },
  DEVKIT_SIMULATION_FAILED: { code: "E9108", status: 422, message: "Simulation failed" },
  DEVKIT_CONFORMANCE_FAILED: { code: "E9109", status: 422, message: "Runtime conformance check failed" },
  DEVKIT_BOT_UNAVAILABLE: { code: "E9110", status: 422, message: "getLegalActions unavailable; supply --scenario" },
});

const STATUS_BY_CODE = Object.fromEntries(
  Object.values(ErrorDefs).map((entry) => [entry.code, entry.status]),
);

export class DevKitError extends Error {
  constructor(def, details = null, cause = undefined) {
    super(details?.reason ? `${def.code}: ${details.reason}` : `${def.code}: ${def.message}`, cause ? { cause } : undefined);
    this.name = "DevKitError";
    this.code = def.code;
    this.status = def.status;
    if (details) this.details = details;
  }

  toClient() {
    return { code: this.code };
  }
}

export function statusOf(code) {
  return STATUS_BY_CODE[code] ?? 500;
}

export function isStructuredError(err) {
  return Boolean(err && typeof err.code === "string" && typeof err.status === "number");
}

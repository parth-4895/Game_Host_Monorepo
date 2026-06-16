//error codes
export const SDKErrorCode = Object.freeze({ //prevents the alteration at runtime, of the entries
  // PROTOCOL
  INVALID_OPCODE: "INVALID_OPCODE",
  INVALID_SCHEMA: "INVALID_SCHEMA",
  UNKNOWN_COMMAND: "UNKNOWN_COMMAND",
  NOT_READY: "NOT_READY",
  VERSION_UNSUPPORTED: "VERSION_UNSUPPORTED",
  VERSION_DEPRECATED: "VERSION_DEPRECATED",

  // NETWORK
  SHELL_TIMEOUT: "SHELL_TIMEOUT",
  SOCKET_DISCONNECTED: "SOCKET_DISCONNECTED",
  REQUEST_TIMEOUT: "REQUEST_TIMEOUT",

  // APPLICATION
  INVALID_MOVE: "INVALID_MOVE",
  NOT_YOUR_TURN: "NOT_YOUR_TURN",
  ROOM_NOT_FOUND: "ROOM_NOT_FOUND",
  ROOM_FULL: "ROOM_FULL",
  INVALID_TOKEN: "INVALID_TOKEN",
  SESSION_EXPIRED: "SESSION_EXPIRED",
  PLAYER_NOT_IN_ROOM: "PLAYER_NOT_IN_ROOM",
  GAME_ALREADY_STARTED: "GAME_ALREADY_STARTED",
  GAME_NOT_STARTED: "GAME_NOT_STARTED"

});

export const SDKErrorConfig = Object.freeze({
  [SDKErrorCode.INVALID_OPCODE]:       { category: "PROTOCOL", retryable: false },
  [SDKErrorCode.INVALID_SCHEMA]:       { category: "PROTOCOL", retryable: false },
  [SDKErrorCode.UNKNOWN_COMMAND]:      { category: "PROTOCOL", retryable: false },
  [SDKErrorCode.NOT_READY]:            { category: "PROTOCOL", retryable: false },
  [SDKErrorCode.VERSION_UNSUPPORTED]:  { category: "PROTOCOL", retryable: false },
  [SDKErrorCode.VERSION_DEPRECATED]:   { category: "PROTOCOL", retryable: false },

  [SDKErrorCode.SHELL_TIMEOUT]:        { category: "NETWORK", retryable: true },
  [SDKErrorCode.SOCKET_DISCONNECTED]:  { category: "NETWORK", retryable: true },
  [SDKErrorCode.REQUEST_TIMEOUT]:      { category: "NETWORK", retryable: true },

  [SDKErrorCode.INVALID_MOVE]:         { category: "APPLICATION", retryable: false },
  [SDKErrorCode.NOT_YOUR_TURN]:        { category: "APPLICATION", retryable: false },
  [SDKErrorCode.ROOM_NOT_FOUND]:       { category: "APPLICATION", retryable: false },
  [SDKErrorCode.ROOM_FULL]:            { category: "APPLICATION", retryable: false },
  [SDKErrorCode.INVALID_TOKEN]:        { category: "APPLICATION", retryable: false },
  [SDKErrorCode.SESSION_EXPIRED]:      { category: "APPLICATION", retryable: false },
  [SDKErrorCode.PLAYER_NOT_IN_ROOM]:   { category: "APPLICATION", retryable: false },
  [SDKErrorCode.GAME_ALREADY_STARTED]: { category: "APPLICATION", retryable: false },
  [SDKErrorCode.GAME_NOT_STARTED]:     { category: "APPLICATION", retryable: false }
});


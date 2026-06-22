export const Opcode = {
  HANDSHAKE: 0,
  FRAME: 1,
  CLOSE: 2,
};

export const Command = {
  GET_USER: "GET_USER",
  ENERGY_STATUS: "ENERGY_STATUS",

  // For the lobby
  JOIN_LOBBY: "JOIN_LOBBY",
  LEAVE_LOBBY: "LEAVE_LOBBY",
  GET_LOBBY_STATE: "GET_LOBBY_STATE",

  // Matchmaking
  START_MATCHMAKING: "START_MATCHMAKING",
  CANCEL_MATCHMAKING: "CANCEL_MATCHMAKING",

  //Rooms(for private and friends room)
  CREATE_ROOM: "CREATE_ROOM",
  JOIN_ROOM: "JOIN_ROOM",
  LEAVE_ROOM: "LEAVE_ROOM",
  GET_ROOM_STATE: "GET_ROOM_STATE", // room snapshot on reconnect
  KICK_PLAYER: "KICK_PLAYER",
  START_MATCH: "START_MATCH",
  //match related
  JOIN_MATCH: "JOIN_MATCH",
  LEAVE_MATCH: "LEAVE_MATCH",
  GET_MATCH: "GET_MATCH",
  //gameplay
  SEND_ACTION: "SEND_ACTION",

  SHOW_AD_BREAK: "SHOW_AD_BREAK",
  CLOSE_AD: "CLOSE_AD",

  PURCHASE_ITEM: "PURCHASE_ITEM",
};

export const PlatformEvent = {
  READY: "READY",
  MATCH_STATE_UPDATE: "MATCH_STATE_UPDATE",
  //PLAYERS RELATED
  PLAYER_JOINED: "PLAYER_JOINED",
  PLAYER_LEFT: "PLAYER_LEFT",
  RECONNECTING: "RECONNECTING",
  RECONNECTED: "RECONNECTED",
  // room related events
  ROOM_CREATED: "ROOM_CREATED",
  ROOM_JOINED: "ROOM_JOINED",
  ROOM_STATE_UPDATE: "ROOM_STATE_UPDATE",
  ROOM_PLAYER_JOINED: "ROOM_PLAYER_JOINED",
  ROOM_PLAYER_LEFT: "ROOM_PLAYER_LEFT",
  ROOM_PLAYER_KICKED: "ROOM_PLAYER_KICKED",
  ROOM_CLOSED: "ROOM_CLOSED",

  // MATCH
  MATCH_JOINED: "MATCH_JOINED",
  MATCH_ENDED: "MATCH_ENDED",

  //Player specific updates
  PLAYER_CONNECTION_LOST: "PLAYER_CONNECTION_LOST",
  PLAYER_CONNECTION_RESTORED: "PLAYER_CONNECTION_RESTORED",

  //GAME RELATED EVENTS
  GAME_EVENT: "GAME_EVENT",
  LOADING: "LOADING",
  LOADED: "LOADED",
  DISCONNECTED: "DISCONNECTED",
  LOBBY_JOINED: "LOBBY_JOINED",
  FRIEND_JOINED: "FRIEND_JOINED",
  ROOM_READY_STATE_UPDATE: "ROOM_READY_STATE_UPDATE",
  LOBBY_STATE_UPDATE: "LOBBY_STATE_UPDATE", //Server tells the sdk what public room the user is in through this event
  PURCHASE_STATUS: "PURCHASE_STATUS",
  ON_TAB_CHANGE: "ON_TAB_CHANGE",
  ON_WINDOW_CHANGE: "ON_WINDOW_CHANGE",
};

export const SUBSCRIBABLE_EVENTS = new Set([
  PlatformEvent.LOBBY_JOINED,
  PlatformEvent.LOBBY_STATE_UPDATE,
  PlatformEvent.ROOM_CREATED,
  PlatformEvent.ROOM_JOINED,
  PlatformEvent.ROOM_STATE_UPDATE,
  PlatformEvent.ROOM_PLAYER_JOINED,
  PlatformEvent.ROOM_PLAYER_LEFT,
  PlatformEvent.ROOM_PLAYER_KICKED,
  PlatformEvent.ROOM_CLOSED,
  PlatformEvent.ROOM_READY_STATE_UPDATE,
  PlatformEvent.FRIEND_JOINED,
  PlatformEvent.LOBBY_STATE_UPDATE,
]);

export const ALWAYS_DELIVERED_EVENTS = new Set([
  PlatformEvent.READY,
  PlatformEvent.MATCH_JOINED,
  PlatformEvent.MATCH_ENDED,
  PlatformEvent.MATCH_STATE_UPDATE,
  PlatformEvent.GAME_EVENT,
  PlatformEvent.RECONNECTING,
  PlatformEvent.RECONNECTED,
  PlatformEvent.DISCONNECTED,
  PlatformEvent.PLAYER_CONNECTION_LOST,
  PlatformEvent.PLAYER_CONNECTION_RESTORED,
]);

export const InternalSignal = {
  REPORT_ERROR: "REPORT_ERROR", // uncaught error forwarded to shell → server
  DEV_LOG: "DEV_LOG", // console proxy in dev mode only
};

export const CommandTimeout = {
  GET_USER: 5000,
  GET_MATCH: 5000,
  SEND_ACTION: 10000,
  LEAVE_MATCH: 8000,
};

export const SDK_VERSION = "1.0.0";

export const ALLOWED_ORIGINS = new Set([
  "https://games.yourconsole.com",
  ...(process.env.NODE_ENV !== "production"
    ? ["http://localhost:5173", "http://localhost:3000"]
    : []),
]);

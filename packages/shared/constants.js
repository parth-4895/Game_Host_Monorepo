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

  // In-room social (REST)
  SEND_INVITE: "SEND_INVITE",

  // Singleplayer sessions (REST to game-server). The server times the session
  // itself, so a game can't claim a longer play time than really happened.
  START_SESSION: "START_SESSION",
  END_SESSION: "END_SESSION",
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

export const InternalSignal = {
  REPORT_ERROR: "REPORT_ERROR", // uncaught error forwarded to shell → server
  DEV_LOG: "DEV_LOG", // console proxy in dev mode only
};

export const CommandTimeout = {
  GET_USER: 5000,
  GET_MATCH: 5000,
  SEND_ACTION: 10000,
  LEAVE_MATCH: 8000,
  END_SESSION: 10000,
};

export const SDK_VERSION = "1.0.0";

// ── Async (turn-by-turn, play-by-mail) games ─────────────────────────────────
// Spoken between console-sdk-async and apps/shell-async. Same [opcode, data]
// tuples as the realtime SDK; only the command/event names differ.

export const AsyncCommand = {
  LOAD_ACTIVE_GAMES: "LOAD_ACTIVE_GAMES",
  LOAD_GAME_STATE: "LOAD_GAME_STATE",
  CREATE_GAME: "CREATE_GAME",
  SUBMIT_MOVE: "SUBMIT_MOVE",
  RESIGN: "RESIGN",
};

export const AsyncEvent = {
  READY: "READY",
  // Pushed by shell-async when the open match changed on the server (an
  // opponent moved). There's no socket for async games; the shell polls.
  GAME_STATE_UPDATE: "GAME_STATE_UPDATE",
};

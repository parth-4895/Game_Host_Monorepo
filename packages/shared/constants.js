export const Opcode = {
  HANDSHAKE : 0,
  FRAME     : 1,
  CLOSE     : 2,
}
 
export const Command = {
  SEND_ACTION  : "SEND_ACTION",
  GET_USER     : "GET_USER",
  GET_ROOM     : "GET_ROOM",
  LEAVE_ROOM   : "LEAVE_ROOM",
  REPORT_ERROR : "REPORT_ERROR",
  DEV_LOG      : "DEV_LOG",
}
 
export const PlatformEvent = {
  READY          : "READY",
  STATE_UPDATE   : "STATE_UPDATE",
  PLAYER_JOINED  : "PLAYER_JOINED",
  PLAYER_LEFT    : "PLAYER_LEFT",
  RECONNECTING   : "RECONNECTING",
  RECONNECTED    : "RECONNECTED",
  GAME_EVENT     : "GAME_EVENT",
}
 
export const CommandTimeout = {
  GET_USER     : 5000,
  GET_ROOM     : 5000,
  SEND_ACTION  : 10000,
  LEAVE_ROOM   : 8000,
}
 
export const SDK_VERSION = "1.0.0"
 
export const ALLOWED_ORIGINS = new Set([
  "https://games.yourconsole.com",
  ...(process.env.NODE_ENV !== "production"
    ? ["http://localhost:5173", "http://localhost:3000"]
    : []),
])

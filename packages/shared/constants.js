export const Opcode = {
  HANDSHAKE : 0,
  FRAME     : 1,
  CLOSE     : 2,
}
 
export const Command = {
  SEND_ACTION  : "SEND_ACTION",
  GET_USER     : "GET_USER",
  GET_MATCH     : "GET_MATCH",
  LEAVE_MATCH   : "LEAVE_MATCH",
  REPORT_ERROR : "REPORT_ERROR",
  DEV_LOG      : "DEV_LOG",
  CREATE_MATCH  : "CREATE_MATCH",
  JOIN_MATCH    : "JOIN_MATCH",
  SHOW_AD_BREAK: "SHOW_AD_BREAK",
  CLOSE_AD     : "CLOSE_AD",
  CLOSE        : "CLOSE",
  JOIN_LOBBY   : "JOIN_LOBBY",
  PURCHASE_ITEM: "PUCHASE_ITEM",
  ENERGY_STATUS : "ENERGY_STATUS",

}
 
export const PlatformEvent = {
  READY          : "READY",
  STATE_UPDATE   : "STATE_UPDATE",
  PLAYER_JOINED  : "PLAYER_JOINED",
  PLAYER_LEFT    : "PLAYER_LEFT",
  RECONNECTING   : "RECONNECTING",
  RECONNECTED    : "RECONNECTED",
  GAME_EVENT     : "GAME_EVENT",
  LOADING        : "LOADING",
  LOADED         : "LOADED",
  DISCONNECTED   : "DISCONNECTED",
  LOBBY_STATE_UPDATE : "LOBBY_STATE_UPDATE", //Server tells the sdk what public room the user is in through this event
  PUCHASE_STATUS : "PURCHASE_STATUS",
  ON_TAB_CHANGE  : "ON_TAB_CHANGE",
  ON_WINDOW_CHANGE: "ON_WINDOW_CHANGE"
}
 
export const CommandTimeout = {
  GET_USER     : 5000,
  GET_MATCH     : 5000,
  SEND_ACTION  : 10000,
  LEAVE_MATCH   : 8000,
}
 
export const SDK_VERSION = "1.0.0"
 
export const ALLOWED_ORIGINS = new Set([
  "https://games.yourconsole.com",
  ...(process.env.NODE_ENV !== "production"
    ? ["http://localhost:5173", "http://localhost:3000"]
    : []),
])

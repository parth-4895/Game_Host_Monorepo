import getUserHandler from "./getUserHandler.js";
import energyStatusHandler from "./energyStatusHandler.js";
import joinLobbyHandler from "./joinLobbyHandler.js";
import leaveLobbyHandler from "./leaveLobbyHandler.js";
import getLobbyStateHandler from "./getLobbyStateHandler.js";
import startMatchmakingHandler from "./startMatchmakingHandler.js";
import cancelMatchmakingHandler from "./cancelMatchmakingHandler.js";
import createRoomHandler from "./createRoomHandler.js";
import joinRoomHandler from "./joinRoomHandler.js";
import leaveRoomHandler from "./leaveRoomHandler.js";
import getRoomStateHandler from "./getRoomStateHandler.js";
import kickPlayerHandler from "./kickPlayerHandler.js";
import startMatchHandler from "./startMatchHandler.js";
import joinMatchHandler from "./joinMatchHandler.js";
import leaveMatchHandler from "./leaveMatchHandler.js";
import getMatchHandler from "./getMatchHandler.js";
import sendActionHandler from "./sendActionHandler.js";
import showAdBreakHandler from "./showAdBreakHandler.js";
import closeAdHandler from "./closeAdHandler.js";
import purchaseItemHandler from "./purchaseItemHandler.js";
import sendInviteHandler from "./sendInviteHandler.js";
import startSessionHandler from "./startSessionHandler.js";
import endSessionHandler from "./endSessionHandler.js";

// Every handler receives { frameId, session, args, nonce, cmd } with args
// already validated against CommandSchemas[cmd], and must reply exactly once.
export const commandRegistry = {
  GET_USER: getUserHandler,
  ENERGY_STATUS: energyStatusHandler,
  JOIN_LOBBY: joinLobbyHandler,
  LEAVE_LOBBY: leaveLobbyHandler,
  GET_LOBBY_STATE: getLobbyStateHandler,
  START_MATCHMAKING: startMatchmakingHandler,
  CANCEL_MATCHMAKING: cancelMatchmakingHandler,
  CREATE_ROOM: createRoomHandler,
  JOIN_ROOM: joinRoomHandler,
  LEAVE_ROOM: leaveRoomHandler,
  GET_ROOM_STATE: getRoomStateHandler,
  KICK_PLAYER: kickPlayerHandler,
  START_MATCH: startMatchHandler,
  JOIN_MATCH: joinMatchHandler,
  LEAVE_MATCH: leaveMatchHandler,
  GET_MATCH: getMatchHandler,
  SEND_ACTION: sendActionHandler,
  SHOW_AD_BREAK: showAdBreakHandler,
  CLOSE_AD: closeAdHandler,
  PURCHASE_ITEM: purchaseItemHandler,
  SEND_INVITE: sendInviteHandler,
  START_SESSION: startSessionHandler,
  END_SESSION: endSessionHandler,
};

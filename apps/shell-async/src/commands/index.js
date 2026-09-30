import handleLoadActiveGames from "./handleLoadActiveGames.js";
import handleLoadGameState from "./handleLoadGameState.js";
import handleCreateGame from "./handleCreateGame.js";
import handleSubmitMove from "./handleSubmitMove.js";
import handleResign from "./handleResign.js";

// Every handler receives { frameId, session, args, nonce, cmd } with args
// already validated against AsyncCommandSchemas[cmd], and must reply once.
export const asyncCommandRegistry = {
  LOAD_ACTIVE_GAMES: handleLoadActiveGames,
  LOAD_GAME_STATE: handleLoadGameState,
  CREATE_GAME: handleCreateGame,
  SUBMIT_MOVE: handleSubmitMove,
  RESIGN: handleResign,
};

/**every server side game extends this class (see files/04-PLUGIN-CONTRACT.md)
the game module must `export default` the plugin class and `export const actionSchema`
(a zod schema for the SEND_ACTION payload)
all methods must be pure: same input -> same output, no side effects, no async*/
export class GamePluginContract {
  // returns the initial JSON-serializable state when the match starts
  getInitialState(playerIds, settings) {
    throw new Error("getInitialState() not implemented");
  }

  // returns { newState, events }, throws InvalidActionError for an illegal action
  applyAction(state, action, playerId) {
    throw new Error("applyAction() not implemented");
  }

  // returns { ended: false } or { ended: true, result: { winnerId, reason, scores } }
  checkWinCondition(state) {
    throw new Error("checkWinCondition() not implemented");
  }

  // called every tick for sync_tick games, returns { newState, events }
  onTick(state, deltaMs) {
    return { newState: state, events: [] };
  }

  // filtered state for one player (hidden cards, fog of war)
  getPlayerView(state, playerId) {
    return state;
  }

  // status: 'hard_ghost' | 'reconnected' | 'left', returns { newState, events } or null
  onPlayerConnectionChange(state, playerId, status) {
    return null;
  }

  // optional: returns the list of legal actions for playerId in the given state.
  // Bots call this to decide what to do. Return formats:
  //   null  → this game does not implement the hook (default)
  //   []    → the player has no legal actions (checkmate, stalemate, not their turn)
  //   [...] → array of game-specific action payloads the player may send
  getLegalActions(state, playerId) {
    return null;
  }

  // optional (sync_state + async): whose turn it is. A sync_state game with it and a manifest
  // turnConfig gets the platform's turn clock (turn/TurnTimer.js); an async game gets its turn
  // order from it instead of seat order
  // getCurrentTurn(state) { return playerId | null }

  // optional (sync_state): the player on turn ran out of time. action: "skip" | "afk_warning"
  // (warnings = missed turns in a row); returns { newState, events } or null for no change.
  // A "forfeit" timeout calls onPlayerConnectionChange(state, playerId, "left") instead.
  // onTurnTimeout(state, playerId, action, warnings) { return null; }

  // must match manifest.executionModel
  getExecutionModel() {
    throw new Error("getExecutionModel() not implemented");
  }
}

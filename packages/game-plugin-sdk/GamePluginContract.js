// every server side game extends this class (see files/04-PLUGIN-CONTRACT.md)
// the game module must `export default` the plugin class and `export const actionSchema`
// (a zod schema for the SEND_ACTION payload)
// all methods must be pure: same input -> same output, no side effects, no async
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

  // must match manifest.executionModel
  getExecutionModel() {
    throw new Error("getExecutionModel() not implemented");
  }
}

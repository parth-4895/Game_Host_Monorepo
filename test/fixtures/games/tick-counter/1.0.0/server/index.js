// test fixture: the smallest real-time (sync_tick) game. every tick adds the elapsed time,
// an action { add: n } adds n to the player's score, the first to 10 wins.
// no imports on purpose (the fixture lives outside the workspace packages): the plugin only
// has to satisfy the contract by shape, and actionSchema only needs safeParse()
export const actionSchema = {
  safeParse(payload) {
    const ok = payload && Number.isInteger(payload.add) && payload.add >= 1 && payload.add <= 5;
    return ok
      ? { success: true, data: { add: payload.add } }
      : { success: false, error: { issues: [{ path: ["add"], message: "integer 1-5 expected" }] } };
  },
};

export default class TickCounter {
  getExecutionModel() {
    return "sync_tick";
  }

  getInitialState(playerIds) {
    return { elapsedMs: 0, ticks: 0, scores: Object.fromEntries(playerIds.map((id) => [id, 0])) };
  }

  applyAction(state, action, playerId) {
    const scores = { ...state.scores, [playerId]: state.scores[playerId] + action.payload.add };
    return { newState: { ...state, scores }, events: [{ type: "ADDED", data: { playerId, add: action.payload.add } }] };
  }

  onTick(state, deltaMs) {
    return { newState: { ...state, elapsedMs: state.elapsedMs + deltaMs, ticks: state.ticks + 1 }, events: [] };
  }

  checkWinCondition(state) {
    const winner = Object.entries(state.scores).find(([, score]) => score >= 10);
    return winner ? { ended: true, result: { winnerId: winner[0], reason: "score", scores: state.scores } } : { ended: false };
  }

  getPlayerView(state, playerId) {
    return { ...state, me: playerId };
  }

  onPlayerConnectionChange() {
    return null;
  }
}

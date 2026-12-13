import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Chess from "../backend/1.0.0/server/index.js";

describe("Chess getLegalActions", () => {
  const plugin = new Chess();
  const playerIds = ["player-white", "player-black"];
  const initialState = plugin.getInitialState(playerIds);

  it("returns all 20 opening moves for white on turn 1", () => {
    const whiteActions = plugin.getLegalActions(initialState, "player-white");
    // 16 pawn moves (8 single + 8 double) + 4 knight moves = 20 legal moves
    assert.equal(whiteActions.length, 20);
    assert.ok(whiteActions.some((a) => a.from === "e2" && a.to === "e4"));
    assert.ok(whiteActions.some((a) => a.from === "g1" && a.to === "f3"));
  });

  it("returns [] for black when it is white's turn", () => {
    const blackActions = plugin.getLegalActions(initialState, "player-black");
    assert.deepEqual(blackActions, []);
  });

  it("returns [] for non-players", () => {
    const spectatorActions = plugin.getLegalActions(initialState, "spectator");
    assert.deepEqual(spectatorActions, []);
  });

  it("returns [] when game has ended by resignation", () => {
    const state = {
      ...initialState,
      endedBy: { reason: "resignation", loser: "player-white" },
    };
    const actions = plugin.getLegalActions(state, "player-white");
    assert.deepEqual(actions, []);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import MiniConnect4Plugin, { actionSchema } from "../server/index.js";

describe("MiniConnect4Plugin", () => {
  const plugin = new MiniConnect4Plugin();
  const players = ["player-1", "player-2"];

  it("initializes a 5x5 board with P1 on turn", () => {
    const state = plugin.getInitialState(players);
    assert.equal(state.rows, 5);
    assert.equal(state.cols, 5);
    assert.equal(plugin.getCurrentTurn(state), "player-1");
    assert.equal(plugin.checkWinCondition(state).ended, false);
  });

  it("validates actionSchema and rejects out-of-bounds or wrong-turn moves", () => {
    assert.equal(actionSchema.safeParse({ column: 2 }).success, true);
    assert.equal(actionSchema.safeParse({ column: -1 }).success, false);
    assert.equal(actionSchema.safeParse({ column: 5 }).success, false);

    const state = plugin.getInitialState(players);
    assert.throws(() => plugin.applyAction(state, { actionId: "a1", payload: { column: 0 } }, "player-2"));
  });

  it("does not mutate input state on applyAction", () => {
    const s0 = plugin.getInitialState(players);
    const snap = JSON.stringify(s0);
    const { newState } = plugin.applyAction(s0, { actionId: "a1", payload: { column: 2 } }, "player-1");
    assert.equal(JSON.stringify(s0), snap);
    assert.equal(newState.board[4][2], "P1");
    assert.equal(plugin.getCurrentTurn(newState), "player-2");
  });

  it("detects horizontal 4-in-a-row win", () => {
    let s = plugin.getInitialState(players);
    const seq = [
      ["player-1", 0], ["player-2", 0],
      ["player-1", 1], ["player-2", 1],
      ["player-1", 2], ["player-2", 2],
      ["player-1", 3],
    ];
    for (const [p, col] of seq) {
      s = plugin.applyAction(s, { actionId: "m", payload: { column: col } }, p).newState;
    }
    const res = plugin.checkWinCondition(s);
    assert.equal(res.ended, true);
    assert.equal(res.result.winnerId, "player-1");
    assert.equal(res.result.reason, "connect_4");
  });

  it("returns legal actions only for the active player", () => {
    const s = plugin.getInitialState(players);
    assert.equal(plugin.getLegalActions(s, "player-1").length, 5);
    assert.equal(plugin.getLegalActions(s, "player-2").length, 0);
  });
});

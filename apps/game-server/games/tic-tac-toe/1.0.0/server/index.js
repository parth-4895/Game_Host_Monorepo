// example server side game: reference for the plugin contract and used for testing the pipeline
import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";

// SEND_ACTION payload of this game, validated in the worker before applyAction
export const actionSchema = z.object({
  cell: z.number().int().min(0).max(8),
});

const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export default class TicTacToe extends GamePluginContract {
  getExecutionModel() {
    return "sync_state";
  }

  getInitialState(playerIds) {
    return {
      board: Array(9).fill(null),
      players: { X: playerIds[0], O: playerIds[1] },
      turn: playerIds[0],
    };
  }

  // the platform runs the turn clock (manifest turnConfig: 30s, skip) for whoever this says
  getCurrentTurn(state) {
    return state.turn;
  }

  // the player on turn ran out of time: "skip" passes the turn on
  onTurnTimeout(state, playerId, action) {
    if (action !== "skip" || state.turn !== playerId) return null;
    const other = state.players.X === playerId ? state.players.O : state.players.X;
    return { newState: { ...state, turn: other }, events: [{ type: "TURN_SKIPPED", data: { by: playerId } }] };
  }

  applyAction(state, action, playerId) {
    if (state.turn !== playerId) {
      throw new InvalidActionError("Not your turn", action.actionId);
    }
    const { cell } = action.payload;
    if (state.board[cell] !== null) {
      throw new InvalidActionError("Cell is already taken", action.actionId);
    }

    const mark = state.players.X === playerId ? "X" : "O";
    const board = [...state.board];
    board[cell] = mark;

    return {
      newState: { ...state, board, turn: mark === "X" ? state.players.O : state.players.X },
      events: [{ type: "MARK_PLACED", data: { cell, mark, by: playerId } }],
    };
  }

  // leaving the match (or not coming back in time) is a forfeit
  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left") return null;
    return {
      newState: { ...state, forfeitedBy: playerId },
      events: [{ type: "PLAYER_FORFEITED", data: { by: playerId } }],
    };
  }

  checkWinCondition(state) {
    if (state.forfeitedBy) {
      const winnerId = state.forfeitedBy === state.players.X ? state.players.O : state.players.X;
      return { ended: true, result: { winnerId, reason: "forfeit", scores: {} } };
    }
    for (const [a, b, c] of LINES) {
      const mark = state.board[a];
      if (mark && mark === state.board[b] && mark === state.board[c]) {
        return { ended: true, result: { winnerId: state.players[mark], reason: "line", scores: {} } };
      }
    }
    if (state.board.every(Boolean)) {
      return { ended: true, result: { winnerId: null, reason: "draw", scores: {} } };
    }
    return { ended: false };
  }
}

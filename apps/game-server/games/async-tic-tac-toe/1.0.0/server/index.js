// example async (turn-by-turn) game: reference for async plugins and used for testing the
// async command path (api -> gs:async -> game worker -> api -> postgres).
// A move is { cell }. Players take turns over hours or days; the platform keeps the match.
import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";

// the move payload, checked before applyAction
export const actionSchema = z.object({
  cell: z.number().int().min(0).max(8),
});

const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export default class AsyncTicTacToe extends GamePluginContract {
  getExecutionModel() {
    return "async";
  }

  getInitialState(playerIds) {
    return {
      board: Array(9).fill(null),
      players: { X: playerIds[0], O: playerIds[1] },
      turn: playerIds[0],
    };
  }

  // the platform asks the game whose turn it is after every move
  getCurrentTurn(state) {
    return state.turn;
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

  // resigning is a forfeit
  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left") return null;
    return { newState: { ...state, forfeitedBy: playerId }, events: [] };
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
    if (state.board.every((cell) => cell !== null)) {
      return { ended: true, result: { winnerId: null, reason: "draw", scores: {} } };
    }
    return { ended: false };
  }
}

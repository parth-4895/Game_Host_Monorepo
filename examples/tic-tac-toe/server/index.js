import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";

export const actionSchema = z.union([
  z.object({
    cell: z.number().int().min(0).max(8),
  }),
  z.object({
    resign: z.literal(true),
  }),
]);

const WIN_LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function winningLine(board) {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { mark: board[a], line };
    }
  }
  return null;
}

export default class TicTacToe extends GamePluginContract {
  getExecutionModel() {
    return "sync_state";
  }

  getInitialState(playerIds) {
    return {
      board: Array(9).fill(null),
      players: { X: playerIds[0], O: playerIds[1] },
      turn: playerIds[0],
      moveCount: 0,
      history: [],
      resignedBy: null,
      forfeitedBy: null,
      winningLine: null,
    };
  }

  getCurrentTurn(state) {
    return state.turn;
  }

  getPlayerView(state, playerId) {
    const myMark = state.players.X === playerId ? "X" : state.players.O === playerId ? "O" : null;
    const outcome = this.checkWinCondition(state);
    return {
      board: [...state.board],
      players: { ...state.players },
      turn: state.turn,
      moveCount: state.moveCount,
      history: state.history.slice(-9),
      winningLine: state.winningLine,
      you: myMark,
      yourTurn: !outcome.ended && state.turn === playerId,
    };
  }

  getLegalActions(state, playerId) {
    if (this.checkWinCondition(state).ended) return [];
    if (state.turn !== playerId) return [];
    const actions = [];
    for (let cell = 0; cell < 9; cell += 1) {
      if (state.board[cell] === null) actions.push({ cell });
    }
    return actions;
  }

  onTurnTimeout(state, playerId, action) {
    if (action !== "skip" || state.turn !== playerId) return null;
    const next = state.players.X === playerId ? state.players.O : state.players.X;
    return {
      newState: { ...state, turn: next },
      events: [{ type: "TURN_SKIPPED", data: { skippedPlayerId: playerId, nextTurn: next } }],
    };
  }

  applyAction(state, action, playerId) {
    const mark = state.players.X === playerId ? "X" : state.players.O === playerId ? "O" : null;
    if (!mark) {
      throw new InvalidActionError("You are not a player in this Tic-Tac-Toe match", action.actionId);
    }
    if (action.payload?.resign) {
      return {
        newState: { ...state, resignedBy: playerId },
        events: [{ type: "PLAYER_RESIGNED", data: { playerId, mark } }],
      };
    }
    if (state.turn !== playerId) {
      throw new InvalidActionError("Not your turn", action.actionId);
    }
    const { cell } = action.payload;
    if (state.board[cell] !== null) {
      throw new InvalidActionError(`Cell ${cell} is already marked`, action.actionId);
    }

    const board = [...state.board];
    board[cell] = mark;
    const win = winningLine(board);
    const nextTurn = mark === "X" ? state.players.O : state.players.X;
    const newState = {
      ...state,
      board,
      turn: nextTurn,
      moveCount: state.moveCount + 1,
      history: [...state.history, { move: state.moveCount + 1, mark, cell, by: playerId }],
      winningLine: win ? win.line : null,
    };

    return {
      newState,
      events: [{ type: "MARK_PLACED", data: { cell, mark, move: newState.moveCount } }],
    };
  }

  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left") return null;
    return {
      newState: { ...state, forfeitedBy: playerId },
      events: [{ type: "PLAYER_FORFEITED", data: { playerId } }],
    };
  }

  checkWinCondition(state) {
    if (state.resignedBy) {
      const winnerId = state.resignedBy === state.players.X ? state.players.O : state.players.X;
      return { ended: true, result: { winnerId, reason: "resignation", scores: { [winnerId]: 1, [state.resignedBy]: 0 } } };
    }
    if (state.forfeitedBy) {
      const winnerId = state.forfeitedBy === state.players.X ? state.players.O : state.players.X;
      return { ended: true, result: { winnerId, reason: "forfeit", scores: { [winnerId]: 1, [state.forfeitedBy]: 0 } } };
    }
    const win = winningLine(state.board);
    if (win) {
      const winnerId = state.players[win.mark];
      const loserId = win.mark === "X" ? state.players.O : state.players.X;
      return { ended: true, result: { winnerId, reason: "line", scores: { [winnerId]: 1, [loserId]: 0 } } };
    }
    if (state.board.every(Boolean)) {
      return { ended: true, result: { winnerId: null, reason: "draw", scores: { [state.players.X]: 0.5, [state.players.O]: 0.5 } } };
    }
    return { ended: false };
  }
}

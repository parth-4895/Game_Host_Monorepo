import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";
import {
  DEFAULT_COLS,
  DEFAULT_ROWS,
  DEFAULT_WIN_LENGTH,
  createBoard,
  dropToken,
  evaluateBoard,
  getLegalColumns,
} from "./engine.js";

export const actionSchema = z.union([
  z.object({ column: z.number().int().min(0).max(DEFAULT_COLS - 1) }),
  z.object({ resign: z.literal(true) }),
]);

export default class MiniConnect4Plugin extends GamePluginContract {
  getExecutionModel() {
    return "sync_state";
  }

  getInitialState(playerIds) {
    return {
      players: { P1: playerIds[0], P2: playerIds[1] },
      rows: DEFAULT_ROWS,
      cols: DEFAULT_COLS,
      winLength: DEFAULT_WIN_LENGTH,
      board: createBoard(DEFAULT_ROWS, DEFAULT_COLS),
      currentPlayer: "P1",
      status: "ACTIVE",
      winner: null,
      winningCells: [],
      lastMove: null,
      moveCount: 0,
      endedBy: null,
    };
  }

  getCurrentTurn(state) {
    if (state.status !== "ACTIVE" || state.endedBy) return null;
    return state.players[state.currentPlayer];
  }

  applyAction(state, action, playerId) {
    const slot = state.players.P1 === playerId ? "P1" : state.players.P2 === playerId ? "P2" : null;
    if (!slot) throw new InvalidActionError("You are not a player in this match", action.actionId);

    if (state.status !== "ACTIVE" || state.endedBy) {
      throw new InvalidActionError("Match has already ended", action.actionId);
    }

    if (action.payload.resign) {
      return {
        newState: {
          ...state,
          status: "WIN",
          winner: slot === "P1" ? "P2" : "P1",
          endedBy: { reason: "resignation", loser: playerId },
        },
        events: [{ type: "RESIGNED", data: { by: playerId } }],
      };
    }

    if (state.currentPlayer !== slot) {
      throw new InvalidActionError("Not your turn", action.actionId);
    }

    const col = action.payload.column;
    if (!Number.isInteger(col) || col < 0 || col >= state.cols) {
      throw new InvalidActionError(`Column ${col} is out of bounds`, action.actionId);
    }

    const dropped = dropToken(state.board, col, slot);
    if (!dropped) {
      throw new InvalidActionError(`Column ${col} is full`, action.actionId);
    }

    const outcome = evaluateBoard(dropped.board, state.winLength);
    const moveRecord = { player: slot, column: col, row: dropped.row };

    const newState = {
      ...state,
      board: dropped.board,
      status: outcome.status,
      winner: outcome.winner,
      winningCells: outcome.winningCells,
      lastMove: moveRecord,
      moveCount: state.moveCount + 1,
      currentPlayer: outcome.status === "ACTIVE" ? (slot === "P1" ? "P2" : "P1") : state.currentPlayer,
    };

    return {
      newState,
      events: [{ type: "DISC_DROPPED", data: { ...moveRecord, by: playerId } }],
    };
  }

  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left" || state.status !== "ACTIVE" || state.endedBy) return null;
    const loserSlot = state.players.P1 === playerId ? "P1" : "P2";
    return {
      newState: {
        ...state,
        status: "WIN",
        winner: loserSlot === "P1" ? "P2" : "P1",
        endedBy: { reason: "forfeit", loser: playerId },
      },
      events: [{ type: "PLAYER_FORFEITED", data: { by: playerId } }],
    };
  }

  checkWinCondition(state) {
    if (state.endedBy) {
      const winnerId = state.endedBy.loser === state.players.P1 ? state.players.P2 : state.players.P1;
      return { ended: true, result: { winnerId, reason: state.endedBy.reason, scores: {} } };
    }
    if (state.status === "DRAW") {
      return { ended: true, result: { winnerId: null, reason: "draw", scores: {} } };
    }
    if (state.status === "WIN" && state.winner) {
      return { ended: true, result: { winnerId: state.players[state.winner], reason: "connect_4", scores: {} } };
    }
    return { ended: false };
  }

  getPlayerView(state, playerId) {
    const you = state.players.P1 === playerId ? "P1" : state.players.P2 === playerId ? "P2" : null;
    const yourTurn = state.status === "ACTIVE" && !state.endedBy && state.currentPlayer === you;
    return {
      players: state.players,
      you,
      rows: state.rows,
      cols: state.cols,
      winLength: state.winLength,
      board: state.board,
      status: state.status,
      currentPlayer: state.currentPlayer,
      yourTurn,
      winner: state.winner,
      winningCells: state.winningCells,
      lastMove: state.lastMove,
      moveCount: state.moveCount,
      legalColumns: yourTurn ? getLegalColumns(state.board) : [],
    };
  }

  getLegalActions(state, playerId) {
    if (state.status !== "ACTIVE" || state.endedBy) return [];
    if (this.getCurrentTurn(state) !== playerId) return [];
    return getLegalColumns(state.board).map((column) => ({ column }));
  }
}

// Connect Four — standalone third-party sync_state server plugin.
// Pure, synchronous, deterministic, lossless JSON state; no Node built-ins.
import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk";
import { InvalidActionError } from "game-plugin-sdk/errors";

export const ROWS = 6;
export const COLS = 7;

export const actionSchema = z.union([
  z.object({
    col: z.number().int().min(0).max(COLS - 1),
  }).strict(),
  z.object({
    resign: z.literal(true),
  }).strict(),
]);

const DIRECTIONS = [
  [0, 1],  // horizontal
  [1, 0],  // vertical
  [1, 1],  // diagonal down-right
  [1, -1], // diagonal down-left
];

function idx(row, col) {
  return row * COLS + col;
}

function findWinningCells(board, row, col, color) {
  for (const [dr, dc] of DIRECTIONS) {
    const line = [[row, col]];
    for (const sign of [-1, 1]) {
      let r = row + dr * sign;
      let c = col + dc * sign;
      while (r >= 0 && r < ROWS && c >= 0 && c < COLS && board[idx(r, c)] === color) {
        line.push([r, c]);
        r += dr * sign;
        c += dc * sign;
      }
    }
    if (line.length >= 4) {
      line.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
      return line.map(([r, c]) => idx(r, c));
    }
  }
  return null;
}

function legalColumnsFor(board) {
  const cols = [];
  for (let c = 0; c < COLS; c++) {
    if (board[idx(0, c)] === null) cols.push(c);
  }
  return cols;
}

function isEnded(state) {
  return Boolean(state.endedBy || state.winner || state.moveCount >= ROWS * COLS);
}

export default class ConnectFourPlugin extends GamePluginContract {
  getExecutionModel() {
    return "sync_state";
  }

  getInitialState(playerIds) {
    if (!Array.isArray(playerIds) || playerIds.length !== 2) {
      throw new Error("Connect Four requires exactly 2 players");
    }
    return {
      players: { r: playerIds[0], y: playerIds[1] },
      // Flat 6x7 row-major board: row 0 is top, row 5 is bottom. Values: "r" | "y" | null.
      board: Array(ROWS * COLS).fill(null),
      turn: "r",
      moveCount: 0,
      lastMove: null,
      winner: null,
      winningCells: [],
      endedBy: null,
    };
  }

  getCurrentTurn(state) {
    if (isEnded(state)) return null;
    return state.players[state.turn];
  }

  applyAction(state, action, playerId) {
    const color = state.players.r === playerId ? "r" : state.players.y === playerId ? "y" : null;
    if (!color) {
      throw new InvalidActionError("You are not a participant in this match", action.actionId);
    }
    if (isEnded(state)) {
      throw new InvalidActionError("Match has already ended", action.actionId);
    }

    if (action.payload.resign === true) {
      return {
        newState: {
          ...state,
          endedBy: { reason: "resignation", loser: playerId },
        },
        events: [{ type: "RESIGNED", data: { by: playerId } }],
      };
    }

    if (state.turn !== color) {
      throw new InvalidActionError("Not your turn", action.actionId);
    }

    const { col } = action.payload;
    let targetRow = -1;
    for (let r = ROWS - 1; r >= 0; r--) {
      if (state.board[idx(r, col)] === null) {
        targetRow = r;
        break;
      }
    }
    if (targetRow === -1) {
      throw new InvalidActionError(`Column ${col + 1} is full`, action.actionId);
    }

    const nextBoard = state.board.slice();
    nextBoard[idx(targetRow, col)] = color;

    const winningCells = findWinningCells(nextBoard, targetRow, col, color);
    const nextMoveCount = state.moveCount + 1;
    const nextTurn = color === "r" ? "y" : "r";

    const newState = {
      players: { r: state.players.r, y: state.players.y },
      board: nextBoard,
      turn: nextTurn,
      moveCount: nextMoveCount,
      lastMove: { row: targetRow, col, color },
      winner: winningCells ? color : null,
      winningCells: winningCells ?? [],
      endedBy: null,
    };

    return {
      newState,
      events: [
        {
          type: "DISC_DROPPED",
          data: { by: playerId, color, row: targetRow, col, moveCount: nextMoveCount },
        },
      ],
    };
  }

  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left" || isEnded(state)) return null;
    if (playerId !== state.players.r && playerId !== state.players.y) return null;
    return {
      newState: {
        ...state,
        endedBy: { reason: "forfeit", loser: playerId },
      },
      events: [{ type: "PLAYER_FORFEITED", data: { by: playerId } }],
    };
  }

  checkWinCondition(state) {
    if (state.endedBy) {
      const { loser, reason } = state.endedBy;
      const winnerId = loser === state.players.r ? state.players.y : state.players.r;
      return {
        ended: true,
        result: {
          winnerId,
          reason,
          scores: { [winnerId]: 1, [loser]: 0 },
        },
      };
    }

    if (state.winner) {
      const winnerId = state.players[state.winner];
      const loserId = state.players[state.winner === "r" ? "y" : "r"];
      return {
        ended: true,
        result: {
          winnerId,
          reason: "connect_four",
          scores: { [winnerId]: 1, [loserId]: 0 },
        },
      };
    }

    if (state.moveCount >= ROWS * COLS) {
      return {
        ended: true,
        result: {
          winnerId: null,
          reason: "draw",
          scores: { [state.players.r]: 0, [state.players.y]: 0 },
        },
      };
    }

    return { ended: false };
  }

  getPlayerView(state, playerId) {
    const you = state.players.r === playerId ? "r" : state.players.y === playerId ? "y" : null;
    const over = isEnded(state);
    return {
      rows: ROWS,
      cols: COLS,
      players: { r: state.players.r, y: state.players.y },
      you,
      board: state.board.slice(),
      turn: state.turn,
      moveCount: state.moveCount,
      lastMove: state.lastMove ? { ...state.lastMove } : null,
      winner: state.winner,
      winningCells: state.winningCells.slice(),
      legalColumns: over || state.turn !== you ? [] : legalColumnsFor(state.board),
      over,
    };
  }

  getLegalActions(state, playerId) {
    if (isEnded(state)) return [];
    if (this.getCurrentTurn(state) !== playerId) return [];
    return legalColumnsFor(state.board).map((col) => ({ col }));
  }
}

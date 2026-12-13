export const DEFAULT_COLS = 5;
export const DEFAULT_ROWS = 5;
export const DEFAULT_WIN_LENGTH = 4;

export function createBoard(rows = DEFAULT_ROWS, cols = DEFAULT_COLS) {
  return Array.from({ length: rows }, () => Array(cols).fill(null));
}

export function getLegalColumns(board) {
  const cols = board[0].length;
  const legal = [];
  for (let c = 0; c < cols; c++) {
    if (board[0][c] === null) legal.push(c);
  }
  return legal;
}

export function dropToken(board, col, slot) {
  const rows = board.length;
  const nextBoard = board.map((r) => [...r]);
  for (let r = rows - 1; r >= 0; r--) {
    if (nextBoard[r][col] === null) {
      nextBoard[r][col] = slot;
      return { board: nextBoard, row: r };
    }
  }
  return null;
}

export function evaluateBoard(board, winLength = DEFAULT_WIN_LENGTH) {
  const rows = board.length;
  const cols = board[0].length;
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const slot = board[r][c];
      if (!slot) continue;
      for (const [dr, dc] of dirs) {
        const cells = [[r, c]];
        for (let step = 1; step < winLength; step++) {
          const nr = r + dr * step;
          const nc = c + dc * step;
          if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) break;
          if (board[nr][nc] !== slot) break;
          cells.push([nr, nc]);
        }
        if (cells.length === winLength) {
          return { status: "WIN", winner: slot, winningCells: cells };
        }
      }
    }
  }

  if (board[0].every((cell) => cell !== null)) {
    return { status: "DRAW", winner: null, winningCells: [] };
  }

  return { status: "ACTIVE", winner: null, winningCells: [] };
}

// Chess rules: a pure, dependency-free module (no I/O, no randomness), so the plugin stays deterministic.
//
// Board: 64 squares, index = rank * 8 + file, a1 = 0, h1 = 7, a8 = 56, h8 = 63.
// A piece is "wP" / "bK" ... (colour, then P N B R Q K). Colours are "w" and "b"; white moves first.
// Position: { board, turn, castling: {wK,wQ,bK,bQ}, ep: square | null, halfmove, fullmove }

export const FILES = "abcdefgh";
export const sq = (name) => FILES.indexOf(name[0]) + (Number(name[1]) - 1) * 8;
export const name = (i) => FILES[i % 8] + (Math.floor(i / 8) + 1);
const file = (i) => i % 8;
const rank = (i) => Math.floor(i / 8);
const other = (c) => (c === "w" ? "b" : "w");

const BACK = ["R", "N", "B", "Q", "K", "B", "N", "R"];

export function initialPosition() {
  const board = Array(64).fill(null);
  for (let f = 0; f < 8; f++) {
    board[f] = "w" + BACK[f];
    board[8 + f] = "wP";
    board[48 + f] = "bP";
    board[56 + f] = "b" + BACK[f];
  }
  return { board, turn: "w", castling: { wK: true, wQ: true, bK: true, bQ: true }, ep: null, halfmove: 0, fullmove: 1 };
}

const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];

const step = (from, df, dr) => {
  const f = file(from) + df;
  const r = rank(from) + dr;
  return f < 0 || f > 7 || r < 0 || r > 7 ? -1 : r * 8 + f;
};

// is `target` attacked by any piece of colour `by`?
export function isAttacked(board, target, by) {
  // pawns: a pawn of `by` attacks diagonally forward, so look one rank back from the target
  const back = by === "w" ? -1 : 1;
  for (const df of [-1, 1]) {
    const s = step(target, df, back);
    if (s >= 0 && board[s] === by + "P") return true;
  }
  for (const [df, dr] of KNIGHT) {
    const s = step(target, df, dr);
    if (s >= 0 && board[s] === by + "N") return true;
  }
  for (const [df, dr] of KING) {
    const s = step(target, df, dr);
    if (s >= 0 && board[s] === by + "K") return true;
  }
  for (const [dirs, sliders] of [[DIAG, "BQ"], [ORTHO, "RQ"]]) {
    for (const [df, dr] of dirs) {
      let s = step(target, df, dr);
      while (s >= 0) {
        const p = board[s];
        if (p) {
          if (p[0] === by && sliders.includes(p[1])) return true;
          break;
        }
        s = step(s, df, dr);
      }
    }
  }
  return false;
}

const kingSquare = (board, colour) => board.indexOf(colour + "K");
export const inCheck = (pos, colour = pos.turn) => isAttacked(pos.board, kingSquare(pos.board, colour), other(colour));

// pseudo-legal moves of the side to move: { from, to, piece, capture?, promotion?, ep?, castle? }
function pseudoMoves(pos) {
  const { board, turn, castling, ep } = pos;
  const moves = [];
  const add = (from, to, extra = {}) => moves.push({ from, to, piece: board[from], ...extra });

  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (!piece || piece[0] !== turn) continue;
    const kind = piece[1];

    if (kind === "P") {
      const dir = turn === "w" ? 1 : -1;
      const startRank = turn === "w" ? 1 : 6;
      const lastRank = turn === "w" ? 7 : 0;
      const pushPawn = (to, extra = {}) => {
        if (rank(to) === lastRank) for (const promotion of ["Q", "R", "B", "N"]) add(from, to, { ...extra, promotion });
        else add(from, to, extra);
      };
      const one = step(from, 0, dir);
      if (one >= 0 && !board[one]) {
        pushPawn(one);
        const two = step(from, 0, 2 * dir);
        if (rank(from) === startRank && !board[two]) add(from, two);
      }
      for (const df of [-1, 1]) {
        const to = step(from, df, dir);
        if (to < 0) continue;
        if (board[to] && board[to][0] !== turn) pushPawn(to, { capture: board[to] });
        else if (to === ep) add(from, to, { capture: other(turn) + "P", ep: true });
      }
    } else if (kind === "N" || kind === "K") {
      for (const [df, dr] of kind === "N" ? KNIGHT : KING) {
        const to = step(from, df, dr);
        if (to < 0 || board[to]?.[0] === turn) continue;
        add(from, to, board[to] ? { capture: board[to] } : {});
      }
    } else {
      const dirs = kind === "B" ? DIAG : kind === "R" ? ORTHO : [...DIAG, ...ORTHO];
      for (const [df, dr] of dirs) {
        let to = step(from, df, dr);
        while (to >= 0) {
          if (board[to]) {
            if (board[to][0] !== turn) add(from, to, { capture: board[to] });
            break;
          }
          add(from, to);
          to = step(to, df, dr);
        }
      }
    }
  }

  // castling: king and rook unmoved, squares between empty, king not in / through / into check
  const home = turn === "w" ? 0 : 56;
  const foe = other(turn);
  if (board[home + 4] === turn + "K" && !isAttacked(board, home + 4, foe)) {
    if (castling[turn + "K"] && board[home + 7] === turn + "R" && !board[home + 5] && !board[home + 6]
      && !isAttacked(board, home + 5, foe) && !isAttacked(board, home + 6, foe)) {
      add(home + 4, home + 6, { castle: "K" });
    }
    if (castling[turn + "Q"] && board[home] === turn + "R" && !board[home + 1] && !board[home + 2] && !board[home + 3]
      && !isAttacked(board, home + 3, foe) && !isAttacked(board, home + 2, foe)) {
      add(home + 4, home + 2, { castle: "Q" });
    }
  }
  return moves;
}

// plays a move on a copy of the position (no legality check)
export function makeMove(pos, move) {
  const board = [...pos.board];
  const { from, to } = move;
  const colour = pos.turn;
  const castling = { ...pos.castling };
  board[to] = move.promotion ? colour + move.promotion : board[from];
  board[from] = null;
  if (move.ep) board[to + (colour === "w" ? -8 : 8)] = null;
  if (move.castle) {
    const home = colour === "w" ? 0 : 56;
    if (move.castle === "K") { board[home + 5] = colour + "R"; board[home + 7] = null; }
    else { board[home + 3] = colour + "R"; board[home] = null; }
  }
  // castling rights go when the king or a rook moves, or a rook is captured on its home square
  if (move.piece[1] === "K") { castling[colour + "K"] = false; castling[colour + "Q"] = false; }
  for (const [s, right] of [[0, "wQ"], [7, "wK"], [56, "bQ"], [63, "bK"]]) {
    if (from === s || to === s) castling[right] = false;
  }
  const double = move.piece[1] === "P" && Math.abs(to - from) === 16;
  return {
    board,
    turn: other(colour),
    castling,
    ep: double ? (from + to) / 2 : null,
    halfmove: move.piece[1] === "P" || move.capture ? 0 : pos.halfmove + 1,
    fullmove: pos.fullmove + (colour === "b" ? 1 : 0),
  };
}

export function legalMoves(pos) {
  return pseudoMoves(pos).filter((m) => !inCheck(makeMove(pos, m), pos.turn));
}

// the legal move for from / to (/ promotion letter "Q" "R" "B" "N", default queen), or null
export function findMove(pos, from, to, promotion) {
  const candidates = legalMoves(pos).filter((m) => m.from === from && m.to === to);
  if (!candidates.length) return null;
  if (!candidates[0].promotion) return candidates[0];
  const want = (promotion ?? "Q").toUpperCase();
  return candidates.find((m) => m.promotion === want) ?? null;
}

// a position key for repetition: pieces, side to move, castling rights and the en passant square
// (only when a pawn could really take, which is what FIDE counts; here: the legal move list has it)
export function positionKey(pos) {
  const rows = pos.board.map((p) => (p ? p[0] + p[1] : "-")).join("");
  const c = ["wK", "wQ", "bK", "bQ"].map((r) => (pos.castling[r] ? 1 : 0)).join("");
  const epCapturable = pos.ep !== null && legalMoves(pos).some((m) => m.ep);
  return `${rows}|${pos.turn}|${c}|${epCapturable ? pos.ep : ""}`;
}

// king versus king, or one minor piece against a bare king, or bishops all on one colour
export function insufficientMaterial(board) {
  const rest = [];
  for (let i = 0; i < 64; i++) {
    const p = board[i];
    if (p && p[1] !== "K") rest.push({ kind: p[1], colour: p[0], square: i });
  }
  if (rest.length === 0) return true;
  if (rest.length === 1) return rest[0].kind === "B" || rest[0].kind === "N";
  if (rest.every((p) => p.kind === "B")) {
    const shade = (p) => (file(p.square) + rank(p.square)) % 2;
    return rest.every((p) => shade(p) === shade(rest[0]));
  }
  return false;
}

// algebraic notation ("Nf3", "exd5", "O-O", "e8=Q+", "Qh5#") of a legal move played in `pos`
export function notation(pos, move) {
  const next = makeMove(pos, move);
  const moves = legalMoves(pos);
  let text;
  if (move.castle) text = move.castle === "K" ? "O-O" : "O-O-O";
  else {
    const kind = move.piece[1];
    const capture = move.capture ? "x" : "";
    if (kind === "P") {
      text = (move.capture ? FILES[file(move.from)] : "") + capture + name(move.to) + (move.promotion ? "=" + move.promotion : "");
    } else {
      // disambiguate when another piece of the same kind can also go there
      const rivals = moves.filter((m) => m.to === move.to && m.piece === move.piece && m.from !== move.from);
      let who = "";
      if (rivals.length) {
        if (!rivals.some((m) => file(m.from) === file(move.from))) who = FILES[file(move.from)];
        else if (!rivals.some((m) => rank(m.from) === rank(move.from))) who = String(rank(move.from) + 1);
        else who = name(move.from);
      }
      text = kind + who + capture + name(move.to);
    }
  }
  if (inCheck(next)) text += legalMoves(next).length ? "+" : "#";
  return text;
}

// { over: false } or { over: true, reason, winner: "w" | "b" | null }
export function outcome(pos, seen = {}) {
  if (!legalMoves(pos).length) {
    return inCheck(pos) ? { over: true, reason: "checkmate", winner: other(pos.turn) } : { over: true, reason: "stalemate", winner: null };
  }
  if (insufficientMaterial(pos.board)) return { over: true, reason: "insufficient_material", winner: null };
  if (pos.halfmove >= 100) return { over: true, reason: "fifty_move_rule", winner: null };
  if ((seen[positionKey(pos)] ?? 0) >= 3) return { over: true, reason: "threefold_repetition", winner: null };
  return { over: false };
}

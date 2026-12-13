// a game.finished event (packages/data/streams/StreamNames.js) of a chess match -> the rows of the
// chess schema (packages/data/migrations/017_createChessSchema.sql). Pure: no I/O.
//
// finalState is the chess plugin's state (apps/chess/backend/1.0.0/server/index.js):
//   { players: { w, b }, pos: { board: [64 x "wP" | null] }, history: [{ from, to, san }], ... }

export const CHESS_GAME_ID = "39c5c0ad-5c98-4626-9270-4fb44c0eec33"; // apps/chess/backend/1.0.0/manifest.json

// 64 chars a1..h8: white upper case, black lower case, "." empty (same as the players' view)
const boardString = (board) => board.map((p) => (p ? (p[0] === "w" ? p[1] : p[1].toLowerCase()) : ".")).join("");

// -> { match, moves } or null when there is nothing to save (another game, or no result: server_error)
export function toChessRows(event) {
  if (event?.gameId !== CHESS_GAME_ID) return null;
  const { finalState: state, result } = event;
  if (!result || !state?.players || !Array.isArray(state.history)) return null;

  const winnerId = result.winnerId ?? null;
  const match = {
    room_code: event.matchId,
    white_id: state.players.w,
    black_id: state.players.b,
    winner_id: winnerId,
    result: winnerId === null ? "draw" : winnerId === state.players.w ? "white" : "black",
    reason: result.reason ?? "unknown",
    move_count: state.history.length,
    final_board: boardString(state.pos.board),
    game_version: event.version ?? "1.0.0",
    ended_at: new Date(event.endedAt ?? Date.now()),
  };
  const moves = state.history.map((m, i) => ({ ply: i + 1, san: m.san, from_sq: m.from, to_sq: m.to }));
  return { match, moves };
}

// the chess rules (engine.js checked against known perft counts) and the plugin, loaded the way the
// worker loads it: through the catalog (apps/game-server/games/chess is a symlink) and run in a RoomRuntime
import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const E = await imp("apps/chess/backend/1.0.0/server/engine.js");
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");
const { RoomRuntime } = await imp("apps/game-server/src/workers/RoomRuntime.js");

const GAME_ID = "39c5c0ad-5c98-4626-9270-4fb44c0eec33";
const gamesDir = path.join(ROOT, "apps/game-server/games");
const catalog = buildCatalog(gamesDir);
const game = await new GameLoader({ getGame: async (id) => catalog[id] }, gamesDir, new PluginValidator()).get(GAME_ID);

// ---------- engine ----------
function fromFen(fen) {
  const [placement, turn, castle, ep] = fen.split(" ");
  const board = Array(64).fill(null);
  placement.split("/").forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) f += Number(ch);
      else board[(7 - i) * 8 + f++] = (ch === ch.toUpperCase() ? "w" : "b") + ch.toUpperCase();
    }
  });
  return { board, turn, castling: { wK: castle.includes("K"), wQ: castle.includes("Q"), bK: castle.includes("k"), bQ: castle.includes("q") }, ep: ep === "-" ? null : E.sq(ep), halfmove: 0, fullmove: 1 };
}
const perft = (pos, depth) => (depth === 0 ? 1 : E.legalMoves(pos).reduce((n, m) => n + perft(E.makeMove(pos, m), depth - 1), 0));

test("perft: the start position", () => {
  const p = E.initialPosition();
  assert.deepEqual([1, 2, 3, 4].map((d) => perft(p, d)), [20, 400, 8902, 197281]);
});
test("perft: Kiwipete (castling, en passant, pins, promotions)", () => {
  const p = fromFen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq -");
  assert.deepEqual([1, 2, 3].map((d) => perft(p, d)), [48, 2039, 97862]);
});
test("perft: an endgame with en passant and discovered checks", () => {
  const p = fromFen("8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - -");
  assert.deepEqual([1, 2, 3, 4].map((d) => perft(p, d)), [14, 191, 2812, 43238]);
});
test("perft: promotions", () => {
  const p = fromFen("n1n5/PPPk4/8/8/8/8/4Kppp/5N1N b - -");
  assert.deepEqual([1, 2, 3].map((d) => perft(p, d)), [24, 496, 9483]);
});

const play = (pos, ...moves) => moves.reduce((p, m) => E.makeMove(p, E.findMove(p, E.sq(m.slice(0, 2)), E.sq(m.slice(2, 4)), m[4])), pos);

test("notation: captures, check, mate, castling, promotion, disambiguation", () => {
  let p = E.initialPosition();
  const san = [];
  for (const m of ["f2f3", "e7e5", "g2g4", "d8h4"]) {
    const mv = E.findMove(p, E.sq(m.slice(0, 2)), E.sq(m.slice(2, 4)));
    san.push(E.notation(p, mv));
    p = E.makeMove(p, mv);
  }
  assert.deepEqual(san, ["f3", "e5", "g4", "Qh4#"]); // fool's mate
  assert.deepEqual(E.outcome(p), { over: true, reason: "checkmate", winner: "b" });

  const c = fromFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq -");
  assert.equal(E.notation(c, E.findMove(c, E.sq("e1"), E.sq("g1"))), "O-O");
  assert.equal(E.notation(c, E.findMove(c, E.sq("e1"), E.sq("c1"))), "O-O-O");
  const d = fromFen("4k3/8/8/8/8/8/4K3/R6R w - -");
  assert.equal(E.notation(d, E.findMove(d, E.sq("a1"), E.sq("d1"))), "Rad1");
  const q = fromFen("4k3/P7/8/8/8/8/8/4K3 w - -");
  assert.equal(E.notation(q, E.findMove(q, E.sq("a7"), E.sq("a8"), "N")), "a8=N");
});
test("castling rules: not out of, through or into check; not after the king moved", () => {
  const through = fromFen("4k3/8/8/8/8/8/5r2/R3K2R w KQ -");
  assert.equal(E.findMove(through, E.sq("e1"), E.sq("g1")), null); // f1 attacked
  assert.ok(E.findMove(through, E.sq("e1"), E.sq("c1"))); // queen side is fine
  const moved = play(fromFen("4k3/8/8/8/8/8/8/R3K2R w KQ -"), "e1e2", "e8e7", "e2e1", "e7e8");
  assert.equal(E.findMove(moved, E.sq("e1"), E.sq("g1")), null);
});
test("en passant: only right after the double step", () => {
  const p = play(E.initialPosition(), "e2e4", "a7a6", "e4e5", "d7d5");
  assert.ok(E.findMove(p, E.sq("e5"), E.sq("d6")), "e5xd6 e.p.");
  const later = play(p, "a2a3", "a6a5");
  assert.equal(E.findMove(later, E.sq("e5"), E.sq("d6")), null, "the chance is gone");
  assert.equal(E.makeMove(p, E.findMove(p, E.sq("e5"), E.sq("d6"))).board[E.sq("d5")], null, "the captured pawn is removed");
});
test("draws: stalemate, insufficient material, fifty moves, threefold repetition", () => {
  assert.equal(E.outcome(fromFen("7k/5Q2/6K1/8/8/8/8/8 b - -")).reason, "stalemate");
  assert.equal(E.outcome(fromFen("7k/8/6K1/8/8/8/8/6B1 w - -")).reason, "insufficient_material");
  assert.equal(E.outcome(fromFen("7k/8/6K1/8/8/8/8/6R1 w - -")).over, false);
  assert.equal(E.outcome({ ...fromFen("7k/8/6K1/8/8/8/8/6R1 w - -"), halfmove: 100 }).reason, "fifty_move_rule");
  assert.equal(E.outcome(fromFen("7k/8/6K1/8/8/8/8/6R1 w - -"), { [E.positionKey(fromFen("7k/8/6K1/8/8/8/8/6R1 w - -"))]: 3 }).reason, "threefold_repetition");
});

// ---------- plugin in a RoomRuntime ----------
let seq = 0;
const newMatch = () => new RoomRuntime({ roomId: "R", game, playerIds: ["alice", "bob"] });
const act = (rt, player, payload) => rt.applyAction(player, { actionId: `a${++seq}`, sequence: seq, payload });
const mv = (rt, player, from, to, promotion) => act(rt, player, promotion ? { from, to, promotion } : { from, to });
const view = (rt, player) => rt.snapshot(player).view;

test("catalog: Chess loads as a two-player turn-based game", () => {
  assert.equal(game.manifest.displayName, "Chess");
  assert.equal(game.manifest.executionModel, "sync_state");
  assert.equal(catalog[GAME_ID] !== undefined, true);
});
test("the first player is white; each player sees the board and their legal moves", () => {
  const rt = newMatch();
  const a = view(rt, "alice");
  assert.equal(a.you, "w");
  assert.equal(view(rt, "bob").you, "b");
  assert.equal(a.board, "RNBQKBNRPPPPPPPP................................pppppppprnbqkbnr");
  assert.equal(a.turn, "w");
  assert.deepEqual(a.legal.e2, ["e3", "e4"]);
  assert.equal(Object.keys(a.legal).length, 10); // 8 pawns + 2 knights
  assert.ok(JSON.stringify(a).length < 1200, "small enough for the WebRTC fast path");
  assert.equal("seen" in a, false);
});
test("refusals: out of turn (E3007), illegal (E3007), bad payload (E3006), not a player (E3003)", () => {
  const rt = newMatch();
  const code = (r) => r.errorCode;
  assert.equal(code(mv(rt, "bob", "e7", "e5")), "E3007");
  assert.match(mv(rt, "bob", "e7", "e5").reason, /Not your turn/);
  assert.equal(code(mv(rt, "alice", "e2", "e5")), "E3007"); // a pawn cannot jump three squares
  assert.equal(code(mv(rt, "alice", "e1", "e2")), "E3007"); // own piece in the way
  assert.equal(code(mv(rt, "alice", "e7", "e5")), "E3007"); // the other side's pawn
  assert.equal(code(act(rt, "alice", { from: "z9", to: "e4" })), "E3006");
  assert.equal(code(act(rt, "alice", { from: "e2" })), "E3006");
  assert.equal(code(mv(rt, "carol", "e2", "e4")), "E3003");
  assert.equal(view(rt, "alice").moveCount, 0, "nothing changed");
  assert.equal(mv(rt, "alice", "e2", "e4").accepted, true);
});
test("a game: fool's mate ends the match, black wins", () => {
  const rt = newMatch();
  mv(rt, "alice", "f2", "f3");
  mv(rt, "bob", "e7", "e5");
  mv(rt, "alice", "g2", "g4");
  const out = mv(rt, "bob", "d8", "h4");
  assert.equal(out.accepted, true);
  assert.deepEqual({ ended: out.win.ended, w: out.win.result.winnerId, r: out.win.result.reason }, { ended: true, w: "bob", r: "checkmate" });
  assert.equal(view(rt, "alice").recent.at(-1).san, "Qh4#");
  assert.deepEqual(out.events.map((e) => e.type), ["MOVE_PLAYED"]);
});
test("promotion honours the chosen piece", () => {
  const rt = newMatch();
  for (const [p, f, t] of [["alice", "a2", "a4"], ["bob", "b7", "b5"], ["alice", "a4", "b5"], ["bob", "a7", "a6"], ["alice", "b5", "a6"], ["bob", "h7", "h6"], ["alice", "a6", "a7"], ["bob", "h6", "h5"]]) {
    assert.equal(mv(rt, p, f, t).accepted, true, `${f}-${t}`);
  }
  assert.equal(mv(rt, "alice", "a7", "b8", "n").accepted, true);
  assert.equal(view(rt, "alice").board[E.sq("b8")], "N");
});
test("resigning, leaving and running out of time end the match", () => {
  const rt = newMatch();
  mv(rt, "alice", "e2", "e4");
  const out = act(rt, "bob", { resign: true });
  assert.deepEqual({ w: out.win.result.winnerId, r: out.win.result.reason }, { w: "alice", r: "resignation" });

  const left = newMatch().connectionChange("alice", "left");
  assert.deepEqual({ w: left.win.result.winnerId, r: left.win.result.reason }, { w: "bob", r: "forfeit" });

  const slow = newMatch();
  assert.equal(slow.turn.playerId, "alice", "the clock runs for white first");
  const timeout = slow.turnTimeout();
  assert.equal(timeout.action, "forfeit");
  assert.equal(timeout.win.result.winnerId, "bob");
});
test("threefold repetition is a draw", () => {
  const rt = newMatch();
  let out;
  for (let i = 0; i < 2; i++) for (const [p, f, t] of [["alice", "g1", "f3"], ["bob", "g8", "f6"], ["alice", "f3", "g1"], ["bob", "f6", "g8"]]) out = mv(rt, p, f, t);
  assert.deepEqual({ e: out.win.ended, r: out.win.result?.reason, w: out.win.result?.winnerId }, { e: true, r: "threefold_repetition", w: null });
});
test("snapshot -> restore continues the same game (worker crash recovery)", () => {
  const rt = newMatch();
  mv(rt, "alice", "e2", "e4");
  mv(rt, "bob", "e7", "e5");
  const copy = new RoomRuntime({ roomId: "R", game, playerIds: [], snapshot: JSON.parse(JSON.stringify(rt.toSnapshot())) });
  assert.deepEqual(view(copy, "alice"), view(rt, "alice"));
  assert.equal(act(copy, "alice", { from: "g1", to: "f3" }).accepted, true);
});
test("the state keeps every move; the view carries only the last 12", () => {
  const rt = newMatch();
  // Giuoco Piano, 14 plies
  const line = "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5d4 c3d4 c5b4 b1c3 f6e4".split(" ");
  line.forEach((m, i) => assert.equal(mv(rt, i % 2 ? "bob" : "alice", m.slice(0, 2), m.slice(2)).accepted, true, m));
  assert.equal(rt.state.history.length, 14);
  assert.equal(rt.state.history[0].san, "e4");
  assert.equal(rt.state.history[2].san, "Nf3");
  assert.equal(rt.state.history[11].san, "Bb4+");
  const v = view(rt, "alice");
  assert.equal(v.recent.length, 12);
  assert.equal(v.recent[0].san, "Nf3");
  assert.equal(v.moveCount, 14);
});

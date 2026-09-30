// chess-store: a game.finished event -> rows of the chess schema, and the consumer's transaction
import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);
const { toChessRows, CHESS_GAME_ID } = await imp("apps/chess-store/src/toChessRows.js");
const { ChessStoreConsumer } = await imp("apps/chess-store/src/ChessStoreConsumer.js");
const { RoomRuntime } = await imp("apps/game-server/src/workers/RoomRuntime.js");
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");

const gamesDir = path.join(ROOT, "apps/game-server/games");
const catalog = buildCatalog(gamesDir);
const game = await new GameLoader({ getGame: async (id) => catalog[id] }, gamesDir, new PluginValidator()).get(CHESS_GAME_ID);

// a real finished match (fool's mate), as the worker would publish it
function finished() {
  const rt = new RoomRuntime({ roomId: "5Z2ASA", game, playerIds: ["alice", "bob"] });
  let seq = 0, win;
  for (const [p, from, to] of [["alice", "f2", "f3"], ["bob", "e7", "e5"], ["alice", "g2", "g4"], ["bob", "d8", "h4"]]) {
    win = rt.applyAction(p, { actionId: `a${++seq}`, sequence: seq, payload: { from, to } }).win;
  }
  return { matchId: rt.roomId, gameId: CHESS_GAME_ID, version: "1.0.0", playerIds: rt.playerIds, reason: "completed", result: win.result, finalState: rt.state, endedAt: 1790000000000 };
}

test("toChessRows: match row and move rows", () => {
  const { match, moves } = toChessRows(finished());
  assert.deepEqual({ ...match, ended_at: match.ended_at.getTime() }, {
    room_code: "5Z2ASA", white_id: "alice", black_id: "bob", winner_id: "bob", result: "black",
    reason: "checkmate", move_count: 4, final_board: "RNBQKBNRPPPPP..P.....P........Pq....p...........pppp.ppprnb.kbnr", game_version: "1.0.0", ended_at: 1790000000000,
  });
  assert.deepEqual(moves.map((m) => [m.ply, m.san, m.from_sq, m.to_sq]), [[1, "f3", "f2", "f3"], [2, "e5", "e7", "e5"], [3, "g4", "g2", "g4"], [4, "Qh4#", "d8", "h4"]]);
});

test("toChessRows: draws, other games and matches without a result are skipped or typed", () => {
  const e = finished();
  assert.equal(toChessRows({ ...e, result: { ...e.result, winnerId: null, reason: "stalemate" } }).match.result, "draw");
  assert.equal(toChessRows({ ...e, gameId: "a81557c4-a456-447e-902f-a417a7a34242" }), null);
  assert.equal(toChessRows({ ...e, result: undefined, reason: "server_error" }), null);
});

// a pool that records the queries of one transaction
function fakePool({ alreadySaved = false, failOn = null } = {}) {
  const log = [];
  const client = {
    query: async (sql, params) => {
      const op = sql.trim().split(/\s+/)[0] + (sql.includes("chess.moves") ? " moves" : sql.includes("chess.matches") ? " matches" : "");
      log.push({ op, params });
      if (failOn && op === failOn) throw new Error("db down");
      return op === "INSERT matches" ? { rowCount: alreadySaved ? 0 : 1, rows: alreadySaved ? [] : [{ id: "match-uuid" }] } : { rowCount: 0, rows: [] };
    },
    release: () => log.push({ op: "release" }),
  };
  return { log, connect: async () => client };
}
const consumer = (pool) => new ChessStoreConsumer({ redis: {}, pool });

test("consumer: one transaction with the match and all its moves", async () => {
  const pool = fakePool();
  await consumer(pool).handle(finished(), "1790-0");
  assert.deepEqual(pool.log.map((l) => l.op), ["BEGIN", "INSERT matches", "INSERT moves", "COMMIT", "release"]);
  assert.equal(pool.log[1].params[1], "1790-0", "the stream entry id is the idempotency key");
  assert.equal(pool.log[2].params[0], "match-uuid", "the moves belong to the generated match id");
  assert.deepEqual(pool.log[2].params[1], [1, 2, 3, 4]);
  assert.deepEqual(pool.log[2].params[2], ["f3", "e5", "g4", "Qh4#"]);
});

test("consumer: a redelivered match is not saved twice; a failure rolls back and is retried", async () => {
  const again = fakePool({ alreadySaved: true });
  await consumer(again).handle(finished(), "1790-0");
  assert.deepEqual(again.log.map((l) => l.op), ["BEGIN", "INSERT matches", "COMMIT", "release"], "no moves inserted");

  const broken = fakePool({ failOn: "INSERT moves" });
  await assert.rejects(consumer(broken).handle(finished(), "1790-1"), /db down/);
  assert.deepEqual(broken.log.map((l) => l.op), ["BEGIN", "INSERT matches", "INSERT moves", "ROLLBACK", "release"]);

  const other = fakePool();
  await consumer(other).handle({ ...finished(), gameId: "a81557c4-a456-447e-902f-a417a7a34242" });
  assert.equal(other.log.length, 0, "another game: the database is not touched");
});

// the running game of a room (what the worker does): the real tic-tac-toe plugin and the
// tick fixture inside RoomRuntime. rules, rejections, win/draw/forfeit, ticks, snapshots
import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { GS, FIXTURES, imp } from "../helpers/paths.mjs";

const { RoomRuntime } = await imp("apps/game-server/src/workers/RoomRuntime.js");
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");

async function load(dir, gameId) {
  const catalog = buildCatalog(dir);
  return new GameLoader({ getGame: async (id) => catalog[id] }, dir, new PluginValidator()).get(gameId);
}
const ttt = await load(path.join(GS, "games"), "a81557c4-a456-447e-902f-a417a7a34242");
const tick = await load(path.join(FIXTURES, "games"), "0b7f7d3c-6a55-4b1e-9d53-2f1c7a7e0001");

const match = () => new RoomRuntime({ roomId: "R1", game: ttt, playerIds: ["x", "o"] });
let seq = { x: 0, o: 0 };
const move = (rt, player, cell, sequence = ++seq[player]) =>
  rt.applyAction(player, { actionId: `${player}-${sequence}`, sequence, payload: { cell } });
test.beforeEach(() => (seq = { x: 0, o: 0 }));

test("initial state and per-player views", () => {
  const rt = match();
  assert.equal(rt.stateVersion, 0);
  assert.deepEqual(rt.state.board, Array(9).fill(null));
  assert.equal(rt.state.turn, "x");
  assert.deepEqual(Object.keys(rt.views()), ["x", "o"]);
});

test("a valid move is applied, bumps the state version and reports an event", () => {
  const rt = match();
  const r = move(rt, "x", 4);
  assert.equal(r.accepted, true);
  assert.equal(r.stateVersion, 1);
  assert.equal(r.views.o.board[4], "X");
  assert.deepEqual(r.events[0], { type: "MARK_PLACED", data: { cell: 4, mark: "X", by: "x" } });
  assert.equal(r.win.ended, false);
});

test("rejections: out of turn / taken cell (E3007), bad payload (E3006), old sequence (E3005), not a player (E3003)", () => {
  const rt = match();
  const outOfTurn = move(rt, "o", 0);
  assert.equal(outOfTurn.errorCode, "E3007");
  assert.equal(outOfTurn.reason, "Not your turn");
  move(rt, "x", 0);
  assert.equal(move(rt, "o", 0).errorCode, "E3007"); // cell taken
  assert.equal(rt.applyAction("o", { actionId: "b", sequence: 99, payload: { cell: "four" } }).errorCode, "E3006");
  assert.equal(move(rt, "x", 1, 1).errorCode, "E3005"); // sequence 1 of x was already used
  assert.equal(move(rt, "z", 1).errorCode, "E3003");
  assert.equal(rt.stateVersion, 1, "rejected actions do not change the state");
});

test("a rejected action still uses up its sequence (resends must use a new one)", () => {
  const rt = match();
  assert.equal(move(rt, "o", 0, 5).errorCode, "E3007");
  assert.equal(move(rt, "o", 0, 5).errorCode, "E3005");
});

test("win on a line", () => {
  const rt = match();
  for (const [p, c] of [["x", 0], ["o", 3], ["x", 1], ["o", 4]]) move(rt, p, c);
  const last = move(rt, "x", 2);
  assert.deepEqual(last.win, { ended: true, result: { winnerId: "x", reason: "line", scores: {} } });
});

test("draw on a full board", () => {
  const rt = match();
  // X O X / X O O / O X X
  for (const [p, c] of [["x", 0], ["o", 1], ["x", 2], ["o", 4], ["x", 3], ["o", 5], ["x", 7], ["o", 6]]) move(rt, p, c);
  assert.deepEqual(move(rt, "x", 8).win, { ended: true, result: { winnerId: null, reason: "draw", scores: {} } });
});

test("leaving is a forfeit, and a player who left cannot act (E3004)", () => {
  const rt = match();
  move(rt, "x", 0);
  const out = rt.connectionChange("o", "left");
  assert.deepEqual(out.win.result, { winnerId: "x", reason: "forfeit", scores: {} });
  assert.equal(move(rt, "o", 1).errorCode, "E3004");
  assert.equal(rt.connectionChange("o", "hard_ghost"), null, "tic-tac-toe ignores ghosts");
});

test("snapshot -> restore continues the match exactly (worker crash recovery)", () => {
  const rt = match();
  move(rt, "x", 0);
  move(rt, "o", 4);
  const restored = new RoomRuntime({ roomId: "R1", game: ttt, playerIds: [], snapshot: JSON.parse(JSON.stringify(rt.toSnapshot())) });
  assert.deepEqual(restored.state, rt.state);
  assert.equal(restored.stateVersion, 2);
  assert.equal(move(restored, "x", 1, 1).errorCode, "E3005", "sequence numbers survive the restore");
  assert.equal(move(restored, "x", 1, 2).accepted, true);
  assert.equal(restored.snapshot("o").stateVersion, 3);
});

test("tick game: onTick advances the state and the version, actions still apply", () => {
  const rt = new RoomRuntime({ roomId: "T1", game: tick, playerIds: ["a", "b"] });
  const t1 = rt.tick(rt.lastTickAt + 50);
  assert.equal(t1.stateVersion, 1);
  assert.equal(t1.views.a.ticks, 1);
  assert.equal(t1.views.a.elapsedMs, 50);
  assert.equal(t1.views.b.me, "b", "per-player view");
  assert.equal(rt.applyAction("a", { actionId: "a1", sequence: 1, payload: { add: 5 } }).stateVersion, 2);
  assert.equal(rt.applyAction("a", { actionId: "a2", sequence: 2, payload: { add: 9 } }).errorCode, "E3006");
  const win = rt.applyAction("a", { actionId: "a3", sequence: 3, payload: { add: 5 } });
  assert.deepEqual(win.win.result.winnerId, "a");
});

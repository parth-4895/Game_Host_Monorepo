// the game.finished hook: when a match ends, the worker hands the game's final state to whoever stores it
// (workerMain: the game.finished stream -> apps/chess-store). Never breaks the match.
import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { GS, imp } from "../helpers/paths.mjs";

const { GameWorker } = await imp("apps/game-server/src/workers/GameWorker.js");
const { BusKind } = await imp("apps/game-server/src/bus/busSchema.js");
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");

const CHESS = "39c5c0ad-5c98-4626-9270-4fb44c0eec33";
const dir = path.join(GS, "games");
const catalog = buildCatalog(dir);
const loader = new GameLoader({ getGame: async (id) => catalog[id] }, dir, new PluginValidator());

async function startWorker(onMatchFinished) {
  const handlers = {};
  const published = [];
  const bus = {
    on: (kind, fn) => (handlers[kind] = fn),
    start: async () => {},
    stop: async () => {},
    publish: async (_c, kind, msg) => published.push({ kind, ...msg }),
  };
  const worker = new GameWorker({ bus, workerId: "w0", mainChannel: "main", gameLoader: loader, heartbeatMs: 3_600_000, onMatchFinished });
  await worker.start();
  await handlers[BusKind.ASSIGN_ROOM]({ roomId: "R1", payload: { gameId: CHESS, playerIds: ["alice", "bob"] } });
  let seq = 0;
  const move = (user, from, to) => handlers[BusKind.ACTION]({ roomId: "R1", userId: user, payload: { actionId: `a${++seq}`, sequence: seq, payload: { from, to } } });
  return { worker, published, move };
}
const foolsMate = async (move) => {
  await move("alice", "f2", "f3");
  await move("bob", "e7", "e5");
  await move("alice", "g2", "g4");
  await move("bob", "d8", "h4");
};

test("a finished match is reported once, with the game's final state", async () => {
  const events = [];
  const { worker, published, move } = await startWorker((e) => events.push(e));
  await foolsMate(move);
  assert.equal(events.length, 1);
  const [e] = events;
  assert.deepEqual({ matchId: e.matchId, gameId: e.gameId, reason: e.reason, players: e.playerIds }, { matchId: "R1", gameId: CHESS, reason: "completed", players: ["alice", "bob"] });
  assert.deepEqual({ winner: e.result.winnerId, why: e.result.reason }, { winner: "bob", why: "checkmate" });
  assert.deepEqual(e.finalState.history.map((m) => m.san), ["f3", "e5", "g4", "Qh4#"]);
  assert.equal(typeof e.endedAt, "number");
  assert.ok(published.some((p) => p.kind === BusKind.MATCH_ENDED), "the normal MATCH_ENDED still goes to main");
  await worker.stop();
});

test("no hook: nothing changes; a failing hook (sync or async) never breaks the match", async () => {
  for (const hook of [null, () => { throw new Error("redis down"); }, async () => { throw new Error("redis down"); }]) {
    const { worker, published, move } = await startWorker(hook);
    await foolsMate(move);
    await new Promise((r) => setImmediate(r));
    assert.ok(published.some((p) => p.kind === BusKind.MATCH_ENDED));
    await worker.stop();
  }
});

// async games end to end without redis / postgres: the api's AsyncGameService talks to the
// game-server's AsyncCommandHandler (+ the real async tic-tac-toe plugin) through a stand-in for
// the gs:async stream that JSON-encodes the payload and wraps the answer exactly like
// StreamCommandConsumer does. Checks that both sides agree on the command contract.
import test from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { GS, imp } from "../helpers/paths.mjs";

const { AsyncGameService } = await imp("apps/api/src/services/AsyncGameService.js");
const { AsyncCommandHandler } = await imp("apps/game-server/src/async/AsyncCommandHandler.js");
const { AsyncMoveProcessor } = await imp("apps/game-server/src/async/AsyncMoveProcessor.js");
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { CatalogUtils } = await imp("apps/game-server/src/gameCatalogScripts/catalogUtils.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");
const { Errors, toAppError } = await imp("packages/errors/index.js");

const GAME_ID = "70cb0da0-29c6-462b-bec0-2f9a67703afc"; // games/async-tic-tac-toe
const X = "00000000-0000-4000-8000-00000000000a";
const O = "00000000-0000-4000-8000-00000000000b";
const MATCH_ID = "00000000-0000-4000-8000-0000000000ff";

const gamesDir = path.join(GS, "games");
const handler = new AsyncCommandHandler({
  processor: new AsyncMoveProcessor({
    gameLoader: new GameLoader(new CatalogUtils(buildCatalog(gamesDir)), gamesDir, new PluginValidator()),
  }),
});

// what the stream does: JSON both ways, errors as { code, reason? } (StreamCommandConsumer)
const gameCommands = {
  sent: [],
  async send({ command, userId, payload }) {
    this.sent.push(command);
    try {
      const data = await handler.run({ command, userId, payload: JSON.parse(JSON.stringify(payload)) });
      return JSON.parse(JSON.stringify({ status: "done", ok: true, data }));
    } catch (err) {
      const error = toAppError(err, Errors.COMMAND_FAILED);
      const reason = error.code === Errors.INVALID_ACTION.code ? error.details?.reason : undefined;
      return { status: "done", ok: false, error: { code: error.code, ...(reason ? { reason } : {}) } };
    }
  },
};

function setup() {
  const db = { match: null, moves: [] };
  const published = [];
  const service = new AsyncGameService({
    pool: { connect: async () => ({ query: async () => {}, release: () => {} }) },
    asyncGameRepo: {
      create: async (m) => (db.match = { ...m, matchId: MATCH_ID, status: "active", resignedIds: [], winnerIds: [], version: 0, moveCount: 0, createdAt: 1, updatedAt: 1, completedAt: null }),
      get: async () => structuredClone(db.match),
      updateIfVersion: async (_id, expected, fields) => {
        if (db.match.version !== expected) return null;
        db.match = { ...db.match, ...fields, updatedAt: 2 };
        return structuredClone(db.match);
      },
      appendMove: async (_id, move) => db.moves.push(move),
      listActiveIdleSince: async (cutoff) => (db.match.status === "active" && db.match.updatedAt < cutoff ? [structuredClone(db.match)] : []),
    },
    gameService: { getGameDetail: async () => ({ game_type: "async", game_name: "TTT", min_players: 2, max_players: 2 }) },
    friendService: { getFriendList: async () => [O] },
    publisher: { publish: async (stream, event) => published.push({ stream, event }) },
    gameCommands,
  });
  return { service, db, published };
}

test("a whole async match: created by the game, played move by move on the game-server, saved by the api", async () => {
  const { service, db, published } = setup();
  const created = await service.createMatch(X, { gameId: GAME_ID, opponentIds: [O] });
  assert.equal(db.match.gameVersion, "1.0.0", "pinned to the version it started with");
  assert.equal(created.currentTurnUserId, X);
  assert.deepEqual(created.state.board, Array(9).fill(null));

  let v = 0;
  for (const [who, cell] of [[X, 0], [O, 3], [X, 1], [O, 4]]) {
    const m = await service.submitMove(who, MATCH_ID, { move: { cell }, expectedVersion: v++ });
    assert.equal(m.status, "active");
  }
  const last = await service.submitMove(X, MATCH_ID, { move: { cell: 2 }, expectedVersion: v });
  assert.equal(last.status, "completed");
  assert.deepEqual(last.winnerIds, [X]);
  assert.deepEqual(db.match.state.board.slice(0, 3), ["X", "X", "X"]);
  assert.equal(db.moves.length, 5);
  assert.equal(published.length, 1);
  assert.deepEqual(published[0].event.results.map((r) => r.outcome), ["win", "loss"]);

  await assert.rejects(service.submitMove(O, MATCH_ID, { move: { cell: 8 }, expectedVersion: 5 }), { code: "INVALID_MOVE" });
});

test("the game-server's refusals reach the api as SDK codes", async () => {
  const { service } = setup();
  await service.createMatch(X, { gameId: GAME_ID, opponentIds: [O] });
  await assert.rejects(service.submitMove(O, MATCH_ID, { move: { cell: 0 }, expectedVersion: 0 }), { code: "NOT_YOUR_TURN" });
  await assert.rejects(service.submitMove(X, MATCH_ID, { move: { cell: 42 }, expectedVersion: 0 }), { code: "INVALID_MOVE" });
  await service.submitMove(X, MATCH_ID, { move: { cell: 4 }, expectedVersion: 0 });
  await assert.rejects(service.submitMove(O, MATCH_ID, { move: { cell: 4 }, expectedVersion: 1 }), { code: "INVALID_MOVE", message: "Cell is already taken" });
  await assert.rejects(service.submitMove(O, MATCH_ID, { move: { cell: 5 }, expectedVersion: 0 }), { code: "STALE_STATE" });
});

test("resigning is the game's forfeit; getMatch goes through the game's view", async () => {
  const { service, published } = setup();
  await service.createMatch(X, { gameId: GAME_ID, opponentIds: [O] });
  const seen = await service.getMatch(O, MATCH_ID);
  assert.deepEqual(seen.state.board, Array(9).fill(null));

  const r = await service.resign(O, MATCH_ID);
  assert.equal(r.status, "completed");
  assert.deepEqual(r.winnerIds, [X]);
  assert.equal(published.length, 1);
});

test("the turn clock: a player who does not move within turnTimeoutHours forfeits (the game's abandonmentAction)", async () => {
  const { service, db, published } = setup();
  await service.createMatch(X, { gameId: GAME_ID, opponentIds: [O] });
  await service.submitMove(X, MATCH_ID, { move: { cell: 4 }, expectedVersion: 0 }); // O is on turn
  db.match.updatedAt = 0;

  const HOUR = 3_600_000;
  assert.deepEqual(await service.expireTurns({ now: 71 * HOUR }), { checked: 1, decided: 0 }, "72h clock: not yet");
  assert.deepEqual(service.turnClocks.get(GAME_ID), { turnTimeoutHours: 72, abandonmentAction: "forfeit" });

  assert.deepEqual(await service.expireTurns({ now: 72 * HOUR }), { checked: 1, decided: 1 });
  assert.equal(db.match.status, "completed");
  assert.deepEqual(db.match.winnerIds, [X]);
  assert.deepEqual(db.match.resignedIds, [O]);
  assert.equal(published.length, 1);
});

// the turn clock of sync_state games (manifest turnConfig): the rules, the room's timeout step
// with the real tic-tac-toe plugin, and the worker running the clock (mocked timers)
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { GS, imp } from "../helpers/paths.mjs";

const { turnClockOf, timeoutStep } = await imp("apps/game-server/src/turn/TurnTimer.js");
const { RoomRuntime } = await imp("apps/game-server/src/workers/RoomRuntime.js");
const { GameWorker } = await imp("apps/game-server/src/workers/GameWorker.js");
const { BusKind } = await imp("apps/game-server/src/bus/busSchema.js");
const { buildCatalog } = await imp("apps/game-server/src/gameCatalogScripts/buildCatalog.js");
const { GameLoader } = await imp("apps/game-server/src/plugins/GameLoader.js");
const { PluginValidator } = await imp("apps/game-server/src/plugins/PluginValidator.js");

const TTT_ID = "a81557c4-a456-447e-902f-a417a7a34242"; // turnConfig: 30s, skip
const dir = path.join(GS, "games");
const catalog = buildCatalog(dir);
const loader = new GameLoader({ getGame: async (id) => catalog[id] }, dir, new PluginValidator());
const ttt = await loader.get(TTT_ID);
const withAction = (turnTimeoutAction, extra = {}) => ({
  ...ttt,
  manifest: { ...ttt.manifest, turnConfig: { turnTimeoutSeconds: 30, turnTimeoutAction, ...extra } },
});
const move = (rt, player, cell, sequence) => rt.applyAction(player, { actionId: `${player}-${sequence}`, sequence, payload: { cell } });

test("rules: only sync_state games with turnConfig and getCurrentTurn get a clock; afk_warning escalates", () => {
  assert.deepEqual(turnClockOf(ttt.manifest, ttt.plugin), { ms: 30_000, action: "skip", maxWarnings: 2 });
  assert.equal(turnClockOf(ttt.manifest, { ...ttt.plugin, getCurrentTurn: undefined }), null);
  assert.equal(turnClockOf({ ...ttt.manifest, executionModel: "sync_tick" }, ttt.plugin), null);
  assert.equal(turnClockOf(withAction("forfeit").manifest, ttt.plugin).action, "forfeit", "the schema's spelling");

  const afk = { ms: 1, action: "afk_warning", maxWarnings: 2 };
  assert.deepEqual([0, 1, 2].map((n) => timeoutStep(afk, n).action), ["afk_warning", "afk_warning", "forfeit"]);
});

test("skip: the game passes the turn; clients get TURN_TIMEOUT + the game's event; the clock follows the turn", () => {
  const rt = new RoomRuntime({ roomId: "R1", game: ttt, playerIds: ["x", "o"] });
  assert.equal(rt.turn.playerId, "x");
  const out = rt.turnTimeout();
  assert.equal(out.action, "skip");
  assert.equal(out.stateVersion, 1);
  assert.deepEqual(out.events.map((e) => e.type), ["TURN_TIMEOUT", "TURN_SKIPPED"]);
  assert.equal(rt.state.turn, "o");
  assert.equal(rt.turn.playerId, "o", "the clock restarted for o");

  move(rt, "o", 4, 1);
  assert.equal(rt.turn.playerId, "x");
});

test("forfeit: the game's leave handling ends the match; afk_warning forfeits after the warnings", () => {
  const rt = new RoomRuntime({ roomId: "R2", game: withAction("forfeit"), playerIds: ["x", "o"] });
  const out = rt.turnTimeout();
  assert.equal(out.action, "forfeit");
  assert.equal(out.win.ended, true);
  assert.equal(out.win.result.winnerId, "o");
  assert.equal(rt.playerStatus.x, "left");

  const afk = new RoomRuntime({ roomId: "R3", game: withAction("afk_warning", { afkWarningsBeforeForfeit: 1 }), playerIds: ["x", "o"] });
  assert.equal(afk.turnTimeout(), null, "warning 1: tic-tac-toe ignores afk warnings, nothing changes");
  assert.equal(afk.turn.playerId, "x", "still x's turn, clock restarted");
  const second = afk.turnTimeout();
  assert.equal(second.action, "forfeit");
  assert.equal(second.win.ended, true);

  const played = new RoomRuntime({ roomId: "R4", game: withAction("afk_warning", { afkWarningsBeforeForfeit: 1 }), playerIds: ["x", "o"] });
  played.turnTimeout();
  move(played, "x", 0, 1);
  assert.equal(played.afkWarnings.x, 0, "playing resets the missed turns");
});

test("the worker runs the clock: a timeout publishes the new state; a move in time stops it", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  try {
    const handlers = {};
    const published = [];
    const bus = {
      on: (kind, fn) => (handlers[kind] = fn),
      start: async () => {},
      stop: async () => {},
      publish: async (_channel, kind, msg) => published.push({ kind, ...msg }),
    };
    const worker = new GameWorker({ bus, workerId: "w0", mainChannel: "main", gameLoader: loader, heartbeatMs: 3_600_000 });
    await worker.start();
    await handlers[BusKind.ASSIGN_ROOM]({ roomId: "R9", payload: { gameId: TTT_ID, playerIds: ["x", "o"] } });

    mock.timers.tick(29_999);
    await Promise.resolve();
    assert.equal(published.filter((p) => p.kind === BusKind.ROOM_EVENTS).length, 0);

    mock.timers.tick(1);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const [timedOut] = published.filter((p) => p.kind === BusKind.ROOM_EVENTS);
    assert.equal(timedOut.payload.events[0].type, "TURN_TIMEOUT");
    assert.equal(timedOut.payload.views.o.turn, "o");

    await handlers[BusKind.ACTION]({ roomId: "R9", userId: "o", payload: { actionId: "a1", sequence: 1, payload: { cell: 4 } } });
    const before = published.length;
    mock.timers.tick(15_000);
    await handlers[BusKind.ACTION]({ roomId: "R9", userId: "x", payload: { actionId: "a2", sequence: 1, payload: { cell: 0 } } });
    mock.timers.tick(20_000); // 35s since o's move, 20s since x's: o's clock was replaced by x's move
    for (let i = 0; i < 5; i++) await Promise.resolve();
    assert.equal(published.slice(before).filter((p) => p.payload?.events?.[0]?.type === "TURN_TIMEOUT").length, 0);
    await worker.stop();
  } finally {
    mock.timers.reset();
  }
});

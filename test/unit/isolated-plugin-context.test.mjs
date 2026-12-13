import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GameLoader } from "../../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../../apps/game-server/src/plugins/PluginValidator.js";
import { SandboxContextBudget } from "../../apps/game-server/src/plugins/SandboxContextBudget.js";
import { GameWorker } from "../../apps/game-server/src/workers/GameWorker.js";
import { WorkerHealthMonitor } from "../../apps/game-server/src/workers/WorkerHealthMonitor.js";
import { BusKind } from "../../apps/game-server/src/bus/busSchema.js";
import { MemoryGameStateRepo } from "../../packages/data/memory/MemoryGameStateRepo.js";

const supportedNode = Number(process.versions.node.split(".")[0]) === 24;
const source = `var ConsoleGame = (() => {
  let moduleCounter = 0;
  return { actionSchema: { safeParse(payload) {
      if (payload.loopSchema) while (true) {}
      return { success: true, data: payload };
    } },
    default: class {
      getExecutionModel() { return 'sync_state'; }
      getInitialState() { return { count: 0, moduleCounter: ++moduleCounter,
        hostGlobals: [typeof process, typeof require, typeof fetch, typeof Buffer].join(':'),
        constructorEscape: (() => { try { return globalThis.constructor.constructor('return typeof process')(); } catch { return 'blocked'; } })() }; }
      getPlayerView(state) { return state; }
      applyAction(state, action) {
        if (action.loop) while (true) {}
        return { newState: { ...state, count: state.count + 1 }, events: [] };
      }
      checkWinCondition() { return { ended: false }; }
      getCurrentTurn() { return 'player-a'; }
      getLegalActions() { return [{ move: true }]; }
      onTick(state, elapsed) { return { newState: { ...state, count: state.count + elapsed }, events: [] }; }
      onTurnTimeout() { return null; }
      onPlayerConnectionChange() { return null; }
    }
  };
})();`;

test("sandbox context budget rejects overload and releases each reservation exactly once", () => {
  const budget = new SandboxContextBudget(2);
  const releaseA = budget.acquire();
  const releaseB = budget.acquire();
  assert.throws(() => budget.acquire(), error => error.code === "E4017");
  assert.deepEqual(budget.snapshot(), { active: 2, maxContexts: 2 });
  assert.equal(releaseA(), true);
  assert.equal(releaseA(), false);
  const releaseC = budget.acquire();
  assert.equal(typeof releaseC, "function");
  releaseB();
  assert.deepEqual(budget.snapshot(), { active: 1, maxContexts: 2 });
  releaseC();
  assert.deepEqual(budget.snapshot(), { active: 0, maxContexts: 2 });
});

test("worker health state keeps sandbox capacity counters from heartbeats", () => {
  const handlers = new Map();
  const monitor = new WorkerHealthMonitor({
    bus: { on: (kind, handler) => handlers.set(kind, handler) },
    roomManager: {}, dispatcher: {}, workerRouter: {}, resultReceiver: {}, reconnectionManager: {},
  });
  monitor.register();
  handlers.get(BusKind.HEARTBEAT)({ payload: {
    workerId: "worker-metrics", rooms: 3, rssMb: 160, sandboxContexts: 2, sandboxMaxContexts: 4,
  } });
  const worker = monitor.getWorkers()["worker-metrics"];
  assert.equal(worker.rooms, 3);
  assert.equal(worker.rssMb, 160);
  assert.equal(worker.sandboxContexts, 2);
  assert.equal(worker.sandboxMaxContexts, 4);
});

test("sandboxed plugin gets a room-owned isolate with JSON-only hooks and timeout disposal", { skip: !supportedNode && "isolated-vm backend is pinned to the Node 24 worker image" }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "isolated-room-context-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "server/context.js"), source);
  const manifest = { gameId: "sandbox-test", executionModel: "sync_state", playerConfig: { minPlayers: 2, maxPlayers: 2 } };
  const loader = new GameLoader({ getGame: async () => ({
    trustLevel: "sandboxed", latestVersion: "1.0.0",
    versions: { "1.0.0": { manifest, serverEntry: "server/index.js" } },
  }) }, root, new PluginValidator(), { isolatedPluginsEnabled: true, contextOptions: { timeoutMs: 25 } });

  const first = await loader.get("sandbox-test");
  const second = await loader.get("sandbox-test");
  try {
    const firstState = first.plugin.getInitialState([]);
    const secondState = second.plugin.getInitialState([]);
    assert.equal(firstState.hostGlobals, "undefined:undefined:undefined:undefined");
    assert.equal(firstState.constructorEscape, "undefined", "the isolate cannot reach the host process through a constructor chain");
    assert.equal(firstState.moduleCounter, 1);
    assert.equal(secondState.moduleCounter, 1);
    assert.deepEqual(first.plugin.applyAction(firstState, { loop: false }).newState, {
      count: 1, moduleCounter: 1, hostGlobals: "undefined:undefined:undefined:undefined", constructorEscape: "undefined",
    });
    assert.equal(first.validatePayload({ count: 1 }).valid, true);
    assert.deepEqual(first.plugin.getLegalActions(firstState, "player-a"), [{ move: true }]);
    assert.equal(first.plugin.getCurrentTurn(firstState), "player-a");
    assert.equal(first.plugin.onPlayerConnectionChange(firstState, "player-a", "left"), null);
    assert.equal(first.plugin.onTurnTimeout(firstState, "player-a"), null);
    assert.equal(first.plugin.onTick(firstState, 2).newState.count, 2);
    assert.deepEqual(first.plugin.checkWinCondition(firstState), { ended: false });

    assert.throws(() => first.plugin.applyAction(firstState, { loop: true }), error => error.code === "E6015");
    assert.throws(() => first.plugin.getExecutionModel(), error => error.code === "E6016");
    assert.equal(second.plugin.getInitialState([]).moduleCounter, 2);
    const schemaContext = await loader.get("sandbox-test");
    assert.throws(() => schemaContext.validatePayload({ loopSchema: true }), error => error.code === "E6015");
    assert.equal(second.plugin.getExecutionModel(), "sync_state", "a schema timeout must not affect sibling isolates");
  } finally {
    first.dispose();
    second.dispose();
  }
});

test("worker enforces one shared sandbox capacity and restores the slot after room disposal", { skip: !supportedNode && "isolated-vm backend is pinned to the Node 24 worker image" }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sandbox-capacity-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "server/context.js"), source);
  const gameId = "sandbox-capacity-test";
  const manifest = { gameId, executionModel: "sync_state", playerConfig: { minPlayers: 2, maxPlayers: 2 } };
  const budget = new SandboxContextBudget(1);
  const loader = new GameLoader({ getGame: async () => ({
    trustLevel: "sandboxed", latestVersion: "1.0.0",
    versions: { "1.0.0": { manifest, serverEntry: "server/index.js" } },
  }) }, root, new PluginValidator(), { isolatedPluginsEnabled: true, sandboxContextBudget: budget });
  const snapshots = new MemoryGameStateRepo();
  const startWorker = async () => {
    const handlers = new Map();
    const heartbeats = [];
    const bus = {
      on: (kind, handler) => handlers.set(kind, handler),
      start: async () => {}, stop: async () => {},
      publish: async (_channel, kind, message) => { if (kind === BusKind.HEARTBEAT) heartbeats.push(message); },
    };
    const worker = new GameWorker({ bus, workerId: "worker-test", mainChannel: "main", gameLoader: loader, snapshotRepo: snapshots, heartbeatMs: 5 });
    await worker.start();
    return { worker, handlers, heartbeats };
  };
  const assign = (handlers, roomId, restore = false) => handlers.get(BusKind.ASSIGN_ROOM)({ roomId, payload: { gameId, playerIds: ["a", "b"], restore } });

  const first = await startWorker();
  t.after(() => first.worker.stop());
  await assign(first.handlers, "one");
  assert.deepEqual(budget.snapshot(), { active: 1, maxContexts: 1 });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(first.heartbeats.at(-1)?.payload.sandboxContexts, 1);
  assert.equal(first.heartbeats.at(-1)?.payload.sandboxMaxContexts, 1);
  await assert.rejects(assign(first.handlers, "two"), error => error.code === "E4017");
  assert.deepEqual([...first.worker.rooms.keys()], ["one"]);

  await new Promise(resolve => setImmediate(resolve));
  await first.worker.stop();
  assert.deepEqual(budget.snapshot(), { active: 0, maxContexts: 1 });

  const recovered = await startWorker();
  t.after(() => recovered.worker.stop());
  await assign(recovered.handlers, "one", true);
  assert.deepEqual(budget.snapshot(), { active: 1, maxContexts: 1 });
  await assert.rejects(assign(recovered.handlers, "two"), error => error.code === "E4017");
  assert.equal(recovered.worker.rooms.get("one").state.count, 0);

  recovered.handlers.get(BusKind.END_ROOM)({ roomId: "one" });
  assert.deepEqual(budget.snapshot(), { active: 0, maxContexts: 1 });
  await assign(recovered.handlers, "two");
  assert.deepEqual([...recovered.worker.rooms.keys()], ["two"]);
  assert.deepEqual(budget.snapshot(), { active: 1, maxContexts: 1 });

  await recovered.worker.stop();
  assert.deepEqual(budget.snapshot(), { active: 0, maxContexts: 1 });
});

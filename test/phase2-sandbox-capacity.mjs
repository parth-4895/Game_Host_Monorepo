// Measures the configured maximum number of per-room isolates in a restricted Node 24 container.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { GameLoader } from "../apps/game-server/src/plugins/GameLoader.js";
import { PluginValidator } from "../apps/game-server/src/plugins/PluginValidator.js";
import { SandboxContextBudget } from "../apps/game-server/src/plugins/SandboxContextBudget.js";
import { GameWorker } from "../apps/game-server/src/workers/GameWorker.js";
import { BusKind } from "../apps/game-server/src/bus/busSchema.js";
import { MemoryGameStateRepo } from "../packages/data/memory/MemoryGameStateRepo.js";

const maxContexts = 4;
const roomCount = 4;
const actionsPerRoom = 25;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "sandbox-capacity-bench-"));
const source = `var ConsoleGame = (() => ({
  actionSchema: { safeParse(payload) { return { success: true, data: payload }; } },
  default: class {
    getExecutionModel() { return 'sync_state'; }
    getInitialState(playerIds) { return { count: 0, playerIds }; }
    applyAction(state, action) { return { newState: { ...state, count: state.count + action.payload.step }, events: [] }; }
    getPlayerView(state) { return state; }
    checkWinCondition() { return { ended: false }; }
  }
}))();`;

let worker;
try {
  await fs.mkdir(path.join(root, "server"));
  await fs.writeFile(path.join(root, "server/context.js"), source);
  const gameId = "phase2-capacity-test";
  const manifest = { gameId, executionModel: "sync_state", playerConfig: { minPlayers: 2, maxPlayers: 2 } };
  const budget = new SandboxContextBudget(maxContexts);
  const gameLoader = new GameLoader({ getGame: async () => ({
    trustLevel: "sandboxed", latestVersion: "1.0.0",
    versions: { "1.0.0": { manifest, serverEntry: "server/index.js" } },
  }) }, root, new PluginValidator(), { isolatedPluginsEnabled: true, sandboxContextBudget: budget });
  const handlers = new Map();
  const heartbeats = [];
  const bus = {
    on: (kind, handler) => handlers.set(kind, handler),
    start: async () => {},
    stop: async () => {},
    publish: async (_channel, kind, message) => { if (kind === BusKind.HEARTBEAT) heartbeats.push(message); },
  };
  worker = new GameWorker({ bus, workerId: "capacity-bench", mainChannel: "main", gameLoader,
    snapshotRepo: new MemoryGameStateRepo(), heartbeatMs: 10 });
  await worker.start();

  const roomIds = Array.from({ length: roomCount }, (_, index) => `capacity-room-${index + 1}`);
  const rssBefore = process.memoryUsage().rss;
  const assignmentMs = [];
  for (const roomId of roomIds) {
    const start = performance.now();
    await handlers.get(BusKind.ASSIGN_ROOM)({ roomId, payload: { gameId, playerIds: ["a", "b"] } });
    assignmentMs.push(Number((performance.now() - start).toFixed(2)));
  }
  assert.deepEqual(budget.snapshot(), { active: maxContexts, maxContexts });

  await assert.rejects(
    handlers.get(BusKind.ASSIGN_ROOM)({ roomId: "capacity-room-overflow", payload: { gameId, playerIds: ["a", "b"] } }),
    error => error.code === "E4017",
    "the fifth room is rejected at the configured cap",
  );
  assert.equal(worker.rooms.size, maxContexts);

  const actionLatenciesMs = [];
  for (let index = 0; index < actionsPerRoom; index++) {
    for (const roomId of roomIds) {
      const start = performance.now();
      await handlers.get(BusKind.ACTION)({ roomId, userId: "a", payload: {
        actionId: `${roomId}:${index + 1}`, sequence: index + 1, payload: { step: 1 },
      } });
      actionLatenciesMs.push(performance.now() - start);
    }
  }

  for (const roomId of roomIds) {
    assert.equal(worker.rooms.get(roomId).state.count, actionsPerRoom);
  }
  await new Promise(resolve => setTimeout(resolve, 20));
  const heartbeat = heartbeats.at(-1)?.payload;
  const sorted = actionLatenciesMs.toSorted((a, b) => a - b);
  const atPercentile = p => Number(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)].toFixed(2));
  const report = {
    contexts: roomCount,
    maxContexts,
    rejectedFifthRoom: true,
    actions: actionLatenciesMs.length,
    assignmentMs,
    actionLatencyMs: { p50: atPercentile(0.5), p95: atPercentile(0.95), max: Number(sorted.at(-1).toFixed(2)) },
    rssMiB: { before: Number((rssBefore / 1024 / 1024).toFixed(1)), after: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)) },
    heartbeat,
  };
  assert.equal(heartbeat?.sandboxContexts, maxContexts);
  assert.equal(heartbeat?.sandboxMaxContexts, maxContexts);
  console.log(JSON.stringify({ passed: true, report }, null, 2));
} finally {
  await worker?.stop().catch(() => {});
  await fs.rm(root, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import test from "node:test";
import { createGameServer } from "../../apps/game-server/src/createGameServer.js";
import { createWorker } from "../../apps/game-server/src/workers/createWorker.js";
import { createMemoryBus } from "../../apps/game-server/src/bus/MemoryBus.js";
import { MemoryRoomStore } from "../../packages/data/memory/MemoryRoomStore.js";
import { MemoryWsTickets } from "../../packages/data/memory/MemoryWsTickets.js";
import { MemoryReconnectTokens } from "../../packages/data/memory/MemoryReconnectTokens.js";
import { MemoryGameStateRepo } from "../../packages/data/memory/MemoryGameStateRepo.js";
import { MemoryStreamPublisher } from "../../packages/data/memory/MemoryStreamPublisher.js";

test("createGameServer with in-memory deps starts, serves health, and stops cleanly", async () => {
  const machineId = "test-machine";
  const bus = createMemoryBus({ machineId, workerId: "worker-0" });
  const roomStore = new MemoryRoomStore();
  const wsTickets = new MemoryWsTickets();
  const reconnectTokens = new MemoryReconnectTokens();
  const publisher = new MemoryStreamPublisher();

  const server = createGameServer(
    {
      port: 0,
      host: "127.0.0.1",
      machineId,
      transportMode: "websocket",
      watchTransportConfig: false,
    },
    {
      bus: bus.main,
      roomStore,
      wsTickets,
      reconnectTokens,
      publisher,
    },
  );

  assert.equal(typeof server.start, "function");
  assert.equal(typeof server.stop, "function");
  assert.equal(typeof server.commands.execute, "function");
  assert.equal(server.roomStore, roomStore);
  assert.equal(server.wsTickets, wsTickets);

  const { port } = await server.start();
  assert.ok(port > 0, `assigned port should be positive, got ${port}`);
  assert.equal(server.port, port);

  const health = server.health();
  assert.equal(health.status, "ok");
  assert.equal(health.machineId, machineId);

  // Check HTTP /health route
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, "ok");

  await server.stop();
});

test("createWorker with in-memory bus starts and stops without error", async () => {
  const machineId = "test-machine";
  const bus = createMemoryBus({ machineId, workerId: "worker-0" });
  const gameStateRepo = new MemoryGameStateRepo();
  const publisher = new MemoryStreamPublisher();

  const worker = createWorker({
    machineId,
    workerId: "worker-0",
    bus: bus.worker,
    gameStateRepo,
    publisher,
  });

  assert.equal(typeof worker.start, "function");
  assert.equal(typeof worker.stop, "function");

  // In MemoryBus, bus.main must be started to receive WORKER_READY
  await bus.main.start();
  await worker.start();
  await worker.stop();
  await bus.main.stop();
});

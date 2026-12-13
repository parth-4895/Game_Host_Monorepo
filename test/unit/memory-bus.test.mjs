import assert from "node:assert/strict";
import test from "node:test";
import { AppError, Errors } from "../../packages/errors/index.js";
import { createMemoryBus } from "../../apps/game-server/src/bus/MemoryBus.js";
import { BusKind } from "../../apps/game-server/src/bus/busSchema.js";
import { channels } from "../../apps/game-server/src/bus/channels.js";

async function startedBus(options = {}) {
  const bus = createMemoryBus({ machineId: "test", requestTimeoutMs: 20, ...options });
  await bus.main.start();
  await bus.worker.start();
  return bus;
}

test("memory bus JSON-copies published messages", async (context) => {
  const bus = await startedBus();
  context.after(() => Promise.all([bus.main.stop(), bus.worker.stop()]));
  const received = new Promise((resolve) => bus.worker.on(BusKind.ACTION, resolve));
  const payload = { actionId: "a1", sequence: 1, payload: { cell: 2 } };

  await bus.main.publish(channels.workerIn("test", "worker-0"), BusKind.ACTION, { roomId: "R1", payload });
  payload.payload.cell = 9;

  assert.equal((await received).payload.payload.cell, 2);
});

test("memory bus preserves message order within a room", async (context) => {
  const bus = await startedBus();
  context.after(() => Promise.all([bus.main.stop(), bus.worker.stop()]));
  const applied = [];
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    bus.worker.on(BusKind.ACTION, async (msg) => {
      applied.push(`start-${msg.payload.sequence}`);
      if (msg.payload.sequence === 1) {
        resolve();
        await new Promise((release) => { releaseFirst = release; });
      }
      applied.push(`end-${msg.payload.sequence}`);
    });
  });

  const channel = channels.workerIn("test", "worker-0");
  await bus.main.publish(channel, BusKind.ACTION, { roomId: "R1", payload: { actionId: "a1", sequence: 1 } });
  await bus.main.publish(channel, BusKind.ACTION, { roomId: "R1", payload: { actionId: "a2", sequence: 2 } });
  await firstStarted;
  assert.deepEqual(applied, ["start-1"]);
  releaseFirst();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(applied, ["start-1", "end-1", "start-2", "end-2"]);
});

test("memory bus returns ACK, NACK, and timeout results", async (context) => {
  const bus = await startedBus();
  context.after(() => Promise.all([bus.main.stop(), bus.worker.stop()]));
  const channel = channels.workerIn("test", "worker-0");
  bus.worker.on(BusKind.GET_SNAPSHOT, async () => ({ stateVersion: 4 }));
  bus.worker.on(BusKind.END_ROOM, async () => { throw new AppError(Errors.ROOM_NOT_ON_WORKER, { roomId: "R1" }); });
  bus.worker.on(BusKind.ASSIGN_ROOM, () => new Promise((resolve) => setTimeout(resolve, 50)));

  assert.deepEqual(await bus.main.request(channel, BusKind.GET_SNAPSHOT, { roomId: "R1" }), { stateVersion: 4 });
  await assert.rejects(
    () => bus.main.request(channel, BusKind.END_ROOM, { roomId: "R1" }),
    { code: Errors.ROOM_NOT_ON_WORKER.code },
  );
  await assert.rejects(
    () => bus.main.request(channel, BusKind.ASSIGN_ROOM, { roomId: "R1" }, 5),
    { code: Errors.BUS_TIMEOUT.code },
  );
});

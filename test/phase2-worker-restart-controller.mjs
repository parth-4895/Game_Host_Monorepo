// Controller for a disposable container that runs phase2-container-worker.mjs.
import assert from "node:assert/strict";
import { createRedisClient } from "../packages/data/dbAcessScripts/redisClient.js";
import { RedisGameStateRepo } from "../packages/data/redis/RedisGameStateRepo.js";
import { BusClient } from "../apps/game-server/src/bus/BusClient.js";
import { channels } from "../apps/game-server/src/bus/channels.js";
import { BusKind } from "../apps/game-server/src/bus/busSchema.js";

const redisUrl = process.env.PHASE2_REDIS_URL;
const roomId = process.env.PHASE2_ROOM_ID;
const phase = process.argv[2];
if (!redisUrl || !roomId || !["prepare", "restore"].includes(phase)) {
  throw new Error("Set PHASE2_REDIS_URL and PHASE2_ROOM_ID, then select prepare or restore");
}
const workerId = "phase2-worker";
const machineId = "phase2-test";
const workerChannel = channels.workerIn(machineId, workerId);
const pub = createRedisClient(redisUrl, "phase2-controller:pub");
const sub = createRedisClient(redisUrl, "phase2-controller:sub");
const data = createRedisClient(redisUrl, "phase2-controller:data");
const bus = new BusClient({ pub, sub, inChannel: channels.mainIn(machineId), source: "phase2-controller" });
const snapshots = new RedisGameStateRepo(data);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
for (const kind of [BusKind.ACTION_RESULT, BusKind.ROOM_EVENTS, BusKind.HEARTBEAT, BusKind.WORKER_READY, BusKind.MATCH_ENDED]) {
  bus.on(kind, () => undefined);
}

async function requestWithRetry(fields) {
  const deadline = Date.now() + 30_000;
  let last;
  while (Date.now() < deadline) {
    try { return await bus.request(workerChannel, BusKind.ASSIGN_ROOM, fields, 500); }
    catch (error) { last = error; await wait(200); }
  }
  throw last ?? new Error("Worker did not become ready");
}

async function sendAction(sequence, amount) {
  await bus.publish(workerChannel, BusKind.ACTION, {
    roomId,
    userId: "player-a",
    payload: { actionId: `phase2-action-${sequence}`, sequence, payload: { amount } },
  });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const raw = await snapshots.getGameState(roomId);
    if (raw && JSON.parse(raw).state.count >= amount) return JSON.parse(raw);
    await wait(25);
  }
  throw new Error(`Timed out waiting for action ${sequence} snapshot`);
}

await bus.start();
try {
  if (phase === "prepare") {
    const ack = await requestWithRetry({ roomId, payload: {
      gameId: "phase2-container-test", version: "1.0.0", playerIds: ["player-a", "player-b"],
    } });
    assert.equal(ack.stateVersion, 0);
    const saved = await sendAction(1, 1);
    assert.equal(saved.state.count, 1, "first container persisted the active room state");
    console.log("PASS: container worker created a room and persisted its first action");
  } else {
    const ack = await requestWithRetry({ roomId, payload: {
      gameId: "phase2-container-test", version: "1.0.0", playerIds: ["player-a", "player-b"], restore: true,
    } });
    assert.equal(ack.stateVersion, 1, "restarted container restored the saved version");
    const saved = await sendAction(2, 3);
    assert.equal(saved.state.count, 4, "restored worker continued from the persisted state");
    await snapshots.clearGameState(roomId);
    console.log("PASS: restarted worker container restored the active room and continued its next action");
  }
} finally {
  await bus.stop().catch(() => {});
  pub.disconnect();
  sub.disconnect();
  data.disconnect();
}

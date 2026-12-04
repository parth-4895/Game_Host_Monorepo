import assert from "node:assert/strict";
import test from "node:test";
import { MemoryGameStateRepo } from "../../packages/data/memory/MemoryGameStateRepo.js";
import { MemoryReconnectTokens } from "../../packages/data/memory/MemoryReconnectTokens.js";
import { MemoryRoomStore } from "../../packages/data/memory/MemoryRoomStore.js";
import { MemoryStreamPublisher } from "../../packages/data/memory/MemoryStreamPublisher.js";
import { MemoryWsTickets } from "../../packages/data/memory/MemoryWsTickets.js";
import { TtlMap } from "../../packages/data/memory/ttlMap.js";

function clock(start = 1_000) {
  let value = start;
  return { now: () => value, advance: (milliseconds) => { value += milliseconds; } };
}

test("memory room store returns JSON copies and preserves close semantics", async () => {
  const time = clock();
  const rooms = new MemoryRoomStore({ entries: new TtlMap({ now: time.now }) });
  const room = { roomId: "R1", host: "alice", players: [{ playerId: "alice" }] };

  await rooms.addRoom(" R1 ", room);
  room.players.push({ playerId: "bob" });

  const stored = await rooms.getRoom("R1");
  assert.deepEqual(stored.players, [{ playerId: "alice" }]);
  stored.host = "changed";
  assert.equal((await rooms.getRoom("R1")).host, "alice");

  await rooms.delRoom("R1", "alice");
  time.advance(300_000);
  await assert.rejects(() => rooms.getRoom("R1"), { code: "E2001" });
});

test("memory tickets expire and are single use", async () => {
  const time = clock();
  const tickets = new MemoryWsTickets({ entries: new TtlMap({ now: time.now }) });

  await tickets.saveToken("alice", "R1", "ticket", 20);
  assert.deepEqual(await tickets.consumeToken("ticket"), { userId: "alice", roomId: "R1" });
  await assert.rejects(() => tickets.consumeToken("ticket"), { code: "E1003" });

  await tickets.saveToken("alice", "R1", "expired", 1);
  time.advance(1_000);
  await assert.rejects(() => tickets.consumeToken("expired"), { code: "E1003" });
});

test("memory reconnect tokens preserve disconnect state and are revocable", async () => {
  const time = clock();
  const tokens = new MemoryReconnectTokens({ entries: new TtlMap({ now: time.now }), now: time.now });

  await tokens.saveSession("resume", { userId: "alice", roomId: "R1" }, 300);
  time.advance(50);
  await tokens.markDisconnected("resume");
  const session = await tokens.consumeToken("resume");
  assert.equal(session.createdAt, 1_000);
  assert.equal(session.disconnectedAt, 1_050);

  await tokens.saveSession("revoked", { userId: "alice", roomId: "R1" }, 300);
  await tokens.revokeToken("revoked");
  await assert.rejects(() => tokens.consumeToken("revoked"), { code: "E1004" });
});

test("memory game state supports save, expiry, and clear", async () => {
  const time = clock();
  const states = new MemoryGameStateRepo({ entries: new TtlMap({ now: time.now }) });

  await states.saveGameState("R1", '{"turn":1}', 1);
  assert.equal(await states.getGameState("R1"), '{"turn":1}');
  time.advance(1_000);
  assert.equal(await states.getGameState("R1"), null);

  await states.saveGameState("R1", '{"turn":2}');
  await states.clearGameState("R1");
  assert.equal(await states.getGameState("R1"), null);
});

test("memory stream publisher keeps JSON copies and caps retained events", async () => {
  const publisher = new MemoryStreamPublisher({ maxLen: 1 });
  const event = { type: "ONE", nested: { value: 1 } };

  const id = await publisher.publish("events", event);
  event.nested.value = 2;
  assert.match(id, /^\d+-1$/);
  assert.deepEqual(publisher.events, [{ id, stream: "events", event: { type: "ONE", nested: { value: 1 } } }]);

  await publisher.publish("events", { type: "TWO" });
  assert.deepEqual(publisher.events.map((entry) => entry.event.type), ["TWO"]);
});

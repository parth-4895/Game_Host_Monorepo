// MessageDispatcher: messages go to the user's socket, a room's messages only to a socket of that room
import test from "node:test";
import assert from "node:assert/strict";
import { imp } from "../helpers/paths.mjs";

const { MessageDispatcher } = await imp("apps/game-server/src/socket/MessageDispatcher.js");
const { ConnectionRegistry } = await imp("apps/game-server/src/session/ConnectionRegistry.js");

function setup() {
  const registry = new ConnectionRegistry();
  const socket = (userId, roomId) => {
    const ws = { userId, roomId, readyState: 1, sent: [], send(raw) { this.sent.push(JSON.parse(raw)); } };
    registry.registerSocketConnection(userId, ws);
    return ws;
  };
  return { dispatcher: new MessageDispatcher(registry), socket };
}

test("delivers to the user's socket; false when the user has none", () => {
  const { dispatcher, socket } = setup();
  const ws = socket("alice", "ROOM_A");
  assert.equal(dispatcher.sendTo("alice", "ROOM_CLOSED", { roomId: "ROOM_A" }), true);
  assert.deepEqual(ws.sent, [{ type: "ROOM_CLOSED", data: { roomId: "ROOM_A" } }]);
  assert.equal(dispatcher.sendTo("nobody", "ERROR", { code: "E9001" }), false);
});

test("a message of another room is dropped (roomId and matchId)", () => {
  const { dispatcher, socket } = setup();
  const ws = socket("alice", "ROOM_B"); // alice moved on to room B
  assert.equal(dispatcher.sendTo("alice", "PLAYER_LEFT", { roomId: "ROOM_A" }), false);
  assert.equal(dispatcher.sendTo("alice", "MATCH_STATE_UPDATE", { matchId: "ROOM_A", sequence: 3 }), false);
  assert.equal(dispatcher.sendTo("alice", "MATCH_STATE_UPDATE", { matchId: "ROOM_B", sequence: 1 }), true);
  assert.deepEqual(ws.sent.map((m) => m.data.matchId), ["ROOM_B"]);
});

test("messages without a room (eg. ERROR) still reach the socket", () => {
  const { dispatcher, socket } = setup();
  const ws = socket("alice", "ROOM_B");
  dispatcher.sendTo("alice", "ERROR", { code: "E3010" });
  assert.deepEqual(ws.sent, [{ type: "ERROR", data: { code: "E3010" } }]);
});

test("broadcast applies the same rule per player", () => {
  const { dispatcher, socket } = setup();
  const a = socket("alice", "ROOM_A");
  const b = socket("bob", "ROOM_B");
  dispatcher.broadcast(["alice", "bob"], "MATCH_ENDED", { matchId: "ROOM_A" });
  assert.equal(a.sent.length, 1);
  assert.equal(b.sent.length, 0);
});

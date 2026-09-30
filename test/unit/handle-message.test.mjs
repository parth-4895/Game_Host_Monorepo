// the game-server's gate for every client message (HandleMessage): size, json, allowlist,
// schema, room phase, host, routing, per-socket ordering, and the webrtc signaling commands
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { imp } from "../helpers/paths.mjs";

const { HandleMessage } = await imp("apps/game-server/src/socket/messageHandlers/HandleMessage.js");
const { createRealtimeTransport } = await imp("apps/game-server/src/transports/index.js");

const OPEN = 1;
function fakeSocket(userId = "alice") {
  return {
    userId,
    roomId: "ROOM1",
    readyState: OPEN,
    sent: [],
    send(raw) {
      this.sent.push(JSON.parse(raw));
    },
  };
}

function setup({ phase = "PLAYING", host = "alice", workerUp = true, extraCommands = {} } = {}) {
  const calls = [];
  const room = { roomId: "ROOM1", phase, host, assignedWorkerId: "w1" };
  const handler = new HandleMessage(
    { getRoomData: async () => room },
    { forwardAction: async (r, userId, data) => calls.push(["action", userId, data]) },
    { startMatch: async (roomId, userId) => calls.push(["start", userId]) },
    { markLeft: async (roomId, userId) => calls.push(["leave", userId]), sendSnapshot: async (ws) => calls.push(["snapshot", ws.userId]) },
    { isAvailable: () => workerUp },
    extraCommands,
  );
  const send = async (ws, message) => {
    handler.handleMsg(ws, Buffer.from(typeof message === "string" ? message : JSON.stringify(message)));
    await ws.messageQueue;
  };
  return { handler, calls, send, room };
}
const cmd = (type, data = {}, sequence = 0) => ({ type, sequence, timestamp: Date.now(), data });
const action = (sequence, payload = { cell: 1 }) => cmd("SEND_ACTION", { actionId: `a${sequence}`, sequence, payload }, sequence);

test("a valid SEND_ACTION is forwarded to the worker unchanged", async () => {
  const { calls, send } = setup();
  const ws = fakeSocket();
  await send(ws, action(1));
  assert.deepEqual(calls, [["action", "alice", { actionId: "a1", sequence: 1, payload: { cell: 1 } }]]);
  assert.deepEqual(ws.sent, []);
});

test("refusals: >10KB (E1009), not json (E1010), unknown command (E1011), bad envelope (E1012)", async () => {
  const { calls, send } = setup();
  const ws = fakeSocket();
  await send(ws, JSON.stringify(cmd("GET_MATCH", { pad: "x".repeat(11 * 1024) })));
  await send(ws, "{not json");
  await send(ws, cmd("CREATE_ROOM", { gameId: "x" })); // room commands belong to the api
  await send(ws, { type: "GET_MATCH", data: {} }); // no sequence / timestamp
  assert.deepEqual(ws.sent.map((m) => m.data.code), ["E1009", "E1010", "E1011", "E1012"]);
  assert.ok(ws.sent.every((m) => m.type === "ERROR" && Object.keys(m.data).length === 1), "only the code goes out");
  assert.equal(calls.length, 0);
});

test("phase and host rules: START_MATCH only by the host while waiting", async () => {
  const waiting = setup({ phase: "waiting" });
  const bob = fakeSocket("bob");
  await waiting.send(bob, cmd("START_MATCH"));
  assert.equal(bob.sent[0].data.code, "E2005");
  const alice = fakeSocket("alice");
  await waiting.send(alice, cmd("START_MATCH"));
  assert.deepEqual(waiting.calls, [["start", "alice"]]);

  const playing = setup({ phase: "PLAYING" });
  await playing.send(alice, cmd("START_MATCH"));
  assert.equal(alice.sent.at(-1).data.code, "E2006");
});

test("a refused SEND_ACTION is answered as ACTION_RESULT (the sdk can settle it), not as ERROR", async () => {
  const { send } = setup({ phase: "waiting" });
  const ws = fakeSocket();
  await send(ws, action(7));
  assert.deepEqual(ws.sent[0], { type: "ACTION_RESULT", data: { roomId: "ROOM1", accepted: false, sequence: 7, actionId: "a7", errorCode: "E2006" } });
});

test("worker down: actions are refused with E3002 (retryable)", async () => {
  const { send, calls } = setup({ workerUp: false });
  const ws = fakeSocket();
  await send(ws, action(3));
  assert.equal(ws.sent[0].data.errorCode, "E3002");
  assert.equal(calls.length, 0);
});

test("GET_MATCH and LEAVE_MATCH reach the reconnection manager", async () => {
  const { send, calls } = setup();
  const ws = fakeSocket();
  await send(ws, cmd("GET_MATCH"));
  await send(ws, cmd("LEAVE_MATCH"));
  assert.deepEqual(calls, [["snapshot", "alice"], ["leave", "alice"]]);
});

test("messages of one socket are handled strictly in order, even when a handler is slow", async () => {
  const order = [];
  const room = { roomId: "ROOM1", phase: "PLAYING", host: "alice" };
  const handler = new HandleMessage(
    { getRoomData: async () => room },
    { forwardAction: async (r, u, data) => { if (data.sequence === 1) await new Promise((r) => setTimeout(r, 50)); order.push(data.sequence); } },
    {}, {}, null,
  );
  const ws = fakeSocket();
  for (const s of [1, 2, 3]) handler.handleMsg(ws, Buffer.from(JSON.stringify(action(s))));
  await ws.messageQueue;
  assert.deepEqual(order, [1, 2, 3]);
});

test("webrtc signaling commands: refused with E8001 in websocket mode, schema-checked (E8003)", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hm-")), "transport.json");
  fs.writeFileSync(file, JSON.stringify({ mode: "websocket" }));
  const transport = createRealtimeTransport({ configFile: file, watch: false });
  const { send } = setup({ extraCommands: transport.commands() });
  const ws = fakeSocket();
  await send(ws, cmd("RTC_OFFER", { sdp: "v=0", type: "offer" }));
  await send(ws, cmd("RTC_OFFER", { sdp: "", type: "answer" }));
  await send(ws, cmd("RTC_ICE_CANDIDATE", { candidate: "c", mid: "0" })); // before any offer
  assert.deepEqual(ws.sent.map((m) => m.data.code), ["E8001", "E8003", "E8010"]);
  assert.equal(transport.getStats().libLoaded, false, "the native library is never loaded in websocket mode");
  await transport.shutdown();
});

test("extra commands cannot override the built-in ones", () => {
  assert.throws(
    () => new HandleMessage({}, {}, {}, {}, null, { SEND_ACTION: { handler() {}, schema: {} } }),
    (e) => e.code === "E1013",
  );
});

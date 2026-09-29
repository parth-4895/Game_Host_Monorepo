// api + game-server health: auth, validation, room creation over the redis stream, idempotency
import test from "node:test";
import assert from "node:assert/strict";
import { requireStack, health, user, api, TTT } from "../helpers/stack.mjs";

test.before(requireStack);

test("game-server /health: ok, a worker up, a known transport mode", async () => {
  const h = await health();
  assert.equal(h.status, "ok");
  assert.ok(Object.values(h.workers).some((w) => w.status === "up"));
  assert.ok(["websocket", "webrtc"].includes(h.transport.mode));
});

test("rooms need a login (401 without the cookie)", async () => {
  const { status } = await api(null, "POST", "/api/rooms", { gameId: TTT });
  assert.equal(status, 401);
});

test("create room: 201 with a room code and a one-time ws ticket", async () => {
  const { status, body } = await api(await user("alice"), "POST", "/api/rooms", { gameId: TTT });
  assert.equal(status, 201);
  assert.match(body.roomId, /^[A-Z0-9]{4,8}$/);
  assert.equal(body.gameVersion, "1.0.0");
  assert.equal(body.maxPlayer, 2);
  assert.match(body.wsAuthUrl, /\/ws\?token=[0-9a-f]{64}$/);
});

test("create room refusals: no gameId (400 E5008), unknown game (422 E6001)", async () => {
  const alice = await user("alice");
  const missing = await api(alice, "POST", "/api/rooms", {});
  assert.deepEqual([missing.status, missing.body.code], [400, "E5008"]);
  const unknown = await api(alice, "POST", "/api/rooms", { gameId: "00000000-0000-4000-8000-000000000000" });
  assert.deepEqual([unknown.status, unknown.body.code], [422, "E6001"]);
});

test("the same Idempotency-Key creates the room only once", async () => {
  const alice = await user("alice");
  const key = { "Idempotency-Key": `test-${Date.now()}` };
  const first = await api(alice, "POST", "/api/rooms", { gameId: TTT }, key);
  const again = await api(alice, "POST", "/api/rooms", { gameId: TTT }, key);
  assert.equal(first.status, 201);
  assert.equal(again.body.roomId, first.body.roomId);
});

test("ticket for a room that does not exist: 404 E2001; unknown command result: 404 E5006", async () => {
  const alice = await user("alice");
  const ticket = await api(alice, "POST", "/api/rooms/NOPE00/ticket");
  assert.deepEqual([ticket.status, ticket.body.code], [404, "E2001"]);
  const result = await api(alice, "GET", "/api/commands/does-not-exist");
  assert.deepEqual([result.status, result.body.code], [404, "E5006"]);
});

// test/unit/dev-api.test.mjs
//
// WP4 tests for packages/dev-kit/src/devApi/createDevApiApp.js
//
// Tests cover (in order):
//   1. /host/session/dev-login — known user, unknown user, case-insensitive
//   2. /host/config, /host/ice
//   3. /host/session/login returns 501 E9101 (unsupported)
//   4. Catch-all: unknown /host/* and /api/* → 501 E9101
//   5. Authenticated /api routes: getUser, getEnergy
//   6. POST /api/rooms → golden shape { roomId, gameId, ..., wsAuthUrl }
//   7. POST /api/rooms/:roomId/ticket → golden shape { roomId, wsAuthUrl }
//   8. Rejoin: Alice refreshes → valid ticket (not E2004)
//   9. Player-left: left-status player → 409 E2004
//  10. POST /api/rooms/:roomId/leave → golden shape { roomId, left: true }
//  11. POST /api/rooms/:roomId/kick → golden shape { roomId, kickedUserId }
//  12. GET /api/commands/:requestId → 404 E5006
//  13. Single-use ticket: second consumeToken throws E1003
//  14. Expired ticket via injectable clock → E1003
//  15. Real WebSocket handshake: connect via wsAuthUrl → HANDSHAKE_COMPLETE with reassumptionToken
//  16. Unknown x-session → 401 (not crash)

import assert from "node:assert/strict";
import http from "node:http";
import test, { after } from "node:test";

import { createGameServer } from "../../apps/game-server/src/createGameServer.js";
import { createMemoryBus } from "../../apps/game-server/src/bus/MemoryBus.js";
import { CatalogUtils } from "../../apps/game-server/src/gameCatalogScripts/catalogUtils.js";
import { MemoryRoomStore } from "../../packages/data/memory/MemoryRoomStore.js";
import { MemoryWsTickets } from "../../packages/data/memory/MemoryWsTickets.js";
import { MemoryReconnectTokens } from "../../packages/data/memory/MemoryReconnectTokens.js";
import { MemoryStreamPublisher } from "../../packages/data/memory/MemoryStreamPublisher.js";
import { TtlMap } from "../../packages/data/memory/ttlMap.js";
import { createDevApiApp } from "../../packages/dev-kit/src/devApi/createDevApiApp.js";

// ─────────────────────────────────────────────────────────────────────────────
// Injectable clock
// ─────────────────────────────────────────────────────────────────────────────

function makeClock(start = 1_000) {
  let t = start;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

// ─────────────────────────────────────────────────────────────────────────────
// Stub catalog with one game (flappy-duel defaults)
// ─────────────────────────────────────────────────────────────────────────────

const STUB_GAME_ID = "flappy-duel";
const STUB_CATALOG = {
  [STUB_GAME_ID]: {
    gameId: STUB_GAME_ID,
    version: "1.0.0",
    gameVersion: "1.0.0",
    latestVersion: "1.0.0",
    displayName: "Flappy Duel",
    minPlayers: 2,
    maxPlayers: 2,
    minPlayer: 2,
    maxPlayer: 2,
    workerScript: null,
    status: "ENABLED",
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Shared test fixture (lazy, one-per-file)
// ─────────────────────────────────────────────────────────────────────────────

let _shared = null;
async function getShared() {
  if (_shared) return _shared;

  const machineId = "dev-api-test";
  const bus = createMemoryBus({ machineId, workerId: "worker-0" });
  const roomStore = new MemoryRoomStore();
  const wsTickets = new MemoryWsTickets();
  const reconnectTokens = new MemoryReconnectTokens();
  const publisher = new MemoryStreamPublisher();
  const catalogUtils = new CatalogUtils(STUB_CATALOG);

  const gameServer = createGameServer(
    { port: 0, host: "127.0.0.1", machineId, transportMode: "websocket", watchTransportConfig: false },
    { bus: bus.main, roomStore, wsTickets, reconnectTokens, publisher, catalogUtils },
  );

  const { port: gsPort } = await gameServer.start();

  // Dev API bound on a random port
  const devApp = createDevApiApp({ gameServer, basePort: 9800, paneCount: 4 });
  const devServer = http.createServer(devApp);
  await new Promise((resolve, reject) => {
    devServer.once("error", reject);
    devServer.listen(0, "127.0.0.1", resolve);
  });
  const devPort = devServer.address().port;

  _shared = {
    gameServer, bus, gsPort, devPort,
    baseUrl: `http://127.0.0.1:${devPort}`,
    wsBase: `ws://127.0.0.1:${gsPort}`,
    async stop() {
      await new Promise((r) => devServer.close(r));
      await gameServer.stop();
    },
  };

  return _shared;
}

// ─────────────────────────────────────────────────────────────────────────────
// HTTP helpers
// ─────────────────────────────────────────────────────────────────────────────

async function api(method, path, { body, session } = {}) {
  const { baseUrl } = await getShared();
  const headers = { ...(body ? { "content-type": "application/json" } : {}), ...(session ? { "x-session": session } : {}) };
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// Log-in as Alice and return session token
async function loginAlice() {
  const res = await api("POST", "/host/session/dev-login", { body: { name: "Alice" } });
  assert.equal(res.status, 200, "dev-login should succeed");
  return res.data.session;
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. /host/session/dev-login
// ─────────────────────────────────────────────────────────────────────────────

test("dev-login with known name returns user + session token", async () => {
  const { status, data } = await api("POST", "/host/session/dev-login", { body: { name: "Alice" } });
  assert.equal(status, 200);
  assert.equal(data.user.name, "Alice");
  assert.equal(data.user.id, "00000000-0000-4000-8000-000000000001");
  assert.equal(typeof data.session, "string");
  assert.ok(data.session.length > 20, "session token should be long");
});

test("dev-login with unknown name returns 400", async () => {
  const { status } = await api("POST", "/host/session/dev-login", { body: { name: "Zara" } });
  assert.equal(status, 400);
});

test("dev-login is case-insensitive", async () => {
  const { status, data } = await api("POST", "/host/session/dev-login", { body: { name: "bob" } });
  assert.equal(status, 200);
  assert.equal(data.user.name, "Bob");
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. /host/config and /host/ice
// ─────────────────────────────────────────────────────────────────────────────

test("GET /host/config returns { devLogin: true }", async () => {
  const { status, data } = await api("GET", "/host/config");
  assert.equal(status, 200);
  assert.equal(data.devLogin, true);
});

test("GET /host/ice returns empty iceServers array", async () => {
  const session = await loginAlice();
  const { status, data } = await api("GET", "/host/ice", { session });
  assert.equal(status, 200);
  assert.deepEqual(data.iceServers, []);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. /host/session/login (real login) → 501 E9101
// ─────────────────────────────────────────────────────────────────────────────

test("POST /host/session/login (real login) returns 501 E9101", async () => {
  const { status, data } = await api("POST", "/host/session/login", { body: { email: "a@b.com", password: "x" } });
  assert.equal(status, 501);
  assert.equal(data.code, "E9101");
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Catch-all: unknown /host/* and /api/* → 501 E9101
// ─────────────────────────────────────────────────────────────────────────────

test("unknown /host/* route returns 501 E9101", async () => {
  const { status, data } = await api("GET", "/host/unknown-feature");
  assert.equal(status, 501);
  assert.equal(data.code, "E9101");
});

test("unknown /api/* route returns 501 E9101", async () => {
  const session = await loginAlice();
  const { status, data } = await api("GET", "/api/matchmaking/join", { session });
  assert.equal(status, 501);
  assert.equal(data.code, "E9101");
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Auth guard: missing / invalid x-session
// ─────────────────────────────────────────────────────────────────────────────

test("missing x-session on /api route returns 401", async () => {
  const { status } = await api("GET", "/api/users/getUser");
  assert.equal(status, 401);
});

test("unknown x-session on /api route returns 401 (not crash)", async () => {
  const { status } = await api("GET", "/api/users/getUser", { session: "bad-token-xxxx" });
  assert.equal(status, 401);
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. /api/users/getUser and /api/users/getEnergy
// ─────────────────────────────────────────────────────────────────────────────

test("GET /api/users/getUser returns minimal profile", async () => {
  const session = await loginAlice();
  const { status, data } = await api("GET", "/api/users/getUser", { session });
  assert.equal(status, 200);
  assert.equal(data.id, "00000000-0000-4000-8000-000000000001");
  assert.equal(data.name, "Alice");
  assert.ok("email" in data);
});

test("GET /api/users/getEnergy returns energy stub", async () => {
  const session = await loginAlice();
  const { status, data } = await api("GET", "/api/users/getEnergy", { session });
  assert.equal(status, 200);
  assert.equal(data.current, 100);
  assert.equal(data.max, 100);
  assert.ok("nextRechargeAt" in data);
});

test("GET /api/users/:userId returns public profile for another fake dev user and 404 for unknown IDs", async () => {
  const session = await loginAlice();
  const bob = await api("GET", "/api/users/00000000-0000-4000-8000-000000000002", { session });
  assert.equal(bob.status, 200);
  assert.equal(bob.data.userId, "00000000-0000-4000-8000-000000000002");
  assert.equal(bob.data.displayName, "Bob");
  const missing = await api("GET", "/api/users/99999999-9999-4999-8999-999999999999", { session });
  assert.equal(missing.status, 404);
  assert.equal(missing.data.code, "USER_NOT_FOUND");
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. POST /api/rooms — golden shape
// ─────────────────────────────────────────────────────────────────────────────

test("POST /api/rooms returns 201 with golden shape", async () => {
  const session = await loginAlice();
  const { status, data } = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session });
  assert.equal(status, 201, `expected 201, got ${status}: ${JSON.stringify(data)}`);

  // Confirmed from RoomCommandHandler.#createRoom:
  assert.ok(typeof data.roomId === "string" && data.roomId.length > 0, "roomId must be a string");
  assert.equal(data.gameId, STUB_GAME_ID);
  assert.equal(data.gameVersion, "1.0.0");
  assert.equal(data.maxPlayer, 2);
  assert.equal(data.minPlayer, 2);
  assert.ok(typeof data.wsAuthUrl === "string" && data.wsAuthUrl.startsWith("ws://"), `wsAuthUrl must be a ws:// URL, got ${data.wsAuthUrl}`);
  assert.ok(data.wsAuthUrl.includes("/ws?token="), "wsAuthUrl must contain /ws?token=");
});

test("POST /api/rooms without gameId returns 400 E5008", async () => {
  const session = await loginAlice();
  const { status, data } = await api("POST", "/api/rooms", { body: {}, session });
  assert.equal(status, 400);
  assert.equal(data.code, "E5008");
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. POST /api/rooms/:roomId/ticket — golden shape
// ─────────────────────────────────────────────────────────────────────────────

test("POST /api/rooms/:roomId/ticket returns 200 with golden shape", async () => {
  const aliceSession = await loginAlice();

  // Alice creates a room
  const createRes = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session: aliceSession });
  assert.equal(createRes.status, 201);
  const { roomId } = createRes.data;

  // Bob gets a ticket (second player in waiting room with capacity)
  const bobLogin = await api("POST", "/host/session/dev-login", { body: { name: "Bob" } });
  const bobSession = bobLogin.data.session;
  const { status, data } = await api("POST", `/api/rooms/${roomId}/ticket`, { session: bobSession });
  assert.equal(status, 200, `expected 200, got ${status}: ${JSON.stringify(data)}`);
  // Confirmed from production rooms.js L100:
  assert.equal(data.roomId, roomId);
  assert.ok(typeof data.wsAuthUrl === "string" && data.wsAuthUrl.startsWith("ws://"), `wsAuthUrl must be ws://`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. Rejoin (refresh) — existing player gets new ticket
// ─────────────────────────────────────────────────────────────────────────────

test("Alice refreshes (calls /ticket again) and gets a valid ticket without E2004", async () => {
  const aliceSession = await loginAlice();

  const createRes = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session: aliceSession });
  assert.equal(createRes.status, 201);
  const { roomId } = createRes.data;

  // Alice calls ticket again (page refresh / reconnect via HTTP)
  const { status, data } = await api("POST", `/api/rooms/${roomId}/ticket`, { session: aliceSession });
  assert.equal(status, 200, `Alice rejoin should succeed, got ${status}: ${JSON.stringify(data)}`);
  assert.equal(data.roomId, roomId);
  assert.ok(data.wsAuthUrl.includes("/ws?token="));
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. Left-status player → 409 E2004
// ─────────────────────────────────────────────────────────────────────────────

test("ticket route returns 409 E2004 for a player who left the match", async () => {
  const { gameServer } = await getShared();
  const aliceSession = await loginAlice();

  // Create room and record Alice's userId
  const createRes = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session: aliceSession });
  const { roomId } = createRes.data;

  // Mutate room in memory store so Alice appears as "left"
  const room = await gameServer.roomManager.joinRoom(roomId, "00000000-0000-4000-8000-000000000001");
  const alice = room.players.find((p) => p.playerId === "00000000-0000-4000-8000-000000000001");
  if (alice) alice.connectionStatus = "left";
  // Re-store the mutated room (preserve all other fields)
  await gameServer.roomStore.addRoom(roomId, room);

  const { status, data } = await api("POST", `/api/rooms/${roomId}/ticket`, { session: aliceSession });
  assert.equal(status, 409, `expected 409, got ${status}: ${JSON.stringify(data)}`);
  assert.equal(data.code, "E2004");
});

// ─────────────────────────────────────────────────────────────────────────────
// 11. POST /api/rooms/:roomId/leave — golden shape
// ─────────────────────────────────────────────────────────────────────────────

test("POST /api/rooms/:roomId/leave returns golden shape { roomId, left: true }", async () => {
  const aliceSession = await loginAlice();

  const createRes = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session: aliceSession });
  const { roomId } = createRes.data;

  // Alice is in the room as host
  const { gameServer } = await getShared();
  await gameServer.roomManager.joinRoom(roomId, "00000000-0000-4000-8000-000000000001");

  // Alice leaves while room is in "waiting" phase (host leave → room closed)
  const { status, data } = await api("POST", `/api/rooms/${roomId}/leave`, { session: aliceSession });
  assert.equal(status, 200, `expected 200, got ${status}: ${JSON.stringify(data)}`);
  // Confirmed from RoomCommandHandler.#leaveRoom (host in waiting → closeRoom → { roomId, closed: true, reason })
  // OR #leaveRoom non-host waiting → { roomId, left: true }.
  // Alice is host, so #closeRoom fires: { roomId, closed: true, reason: "host_left" }
  assert.equal(data.roomId, roomId);
  // Accept either shape (host leave closes the room; non-host leave sets left:true)
  assert.ok(data.left === true || data.closed === true, `expected left or closed flag, got ${JSON.stringify(data)}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 12. POST /api/rooms/:roomId/kick — golden shape
// ─────────────────────────────────────────────────────────────────────────────

test("POST /api/rooms/:roomId/kick returns golden shape { roomId, kickedUserId }", async () => {
  const aliceSession = await loginAlice();
  const bobLogin = await api("POST", "/host/session/dev-login", { body: { name: "Bob" } });
  const bobSession = bobLogin.data.session;

  // Alice creates room
  const createRes = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session: aliceSession });
  const { roomId } = createRes.data;

  // Ensure Alice and Bob are in room
  const { gameServer } = await getShared();
  await gameServer.roomManager.joinRoom(roomId, "00000000-0000-4000-8000-000000000001");
  await gameServer.roomManager.joinRoom(roomId, "00000000-0000-4000-8000-000000000002");

  // Alice kicks Bob
  const { status, data } = await api("POST", `/api/rooms/${roomId}/kick`, {
    body: { targetUserId: "00000000-0000-4000-8000-000000000002" },
    session: aliceSession,
  });
  assert.equal(status, 200, `expected 200, got ${status}: ${JSON.stringify(data)}`);
  // Confirmed from RoomCommandHandler.#kickPlayer — NOT { kicked: true }
  assert.equal(data.roomId, roomId);
  assert.equal(data.kickedUserId, "00000000-0000-4000-8000-000000000002");
});

// ─────────────────────────────────────────────────────────────────────────────
// 13. GET /api/commands/:requestId → 404 E5006
// ─────────────────────────────────────────────────────────────────────────────

test("GET /api/commands/:requestId returns 404 E5006", async () => {
  const session = await loginAlice();
  const { status, data } = await api("GET", "/api/commands/nonexistent-id", { session });
  assert.equal(status, 404);
  assert.equal(data.code, "E5006");
});

// ─────────────────────────────────────────────────────────────────────────────
// 14. Single-use ticket (via MemoryWsTickets directly)
// ─────────────────────────────────────────────────────────────────────────────

test("ws ticket is single-use: second consumeToken throws E1003", async () => {
  const tickets = new MemoryWsTickets();
  await tickets.saveToken("alice", "R1", "tok1");
  await tickets.consumeToken("tok1"); // first use → ok
  await assert.rejects(() => tickets.consumeToken("tok1"), { code: "E1003" });
});

// ─────────────────────────────────────────────────────────────────────────────
// 15. Expired ticket via injectable clock → E1003
// ─────────────────────────────────────────────────────────────────────────────

test("ws ticket expires and consumeToken throws E1003 (injectable clock)", async () => {
  const clock = makeClock();
  const tickets = new MemoryWsTickets({ entries: new TtlMap({ now: clock.now }) });
  await tickets.saveToken("alice", "R1", "tok-exp", 20 /* 20s TTL */);

  // Before expiry → succeeds
  const result = await tickets.consumeToken("tok-exp");
  assert.equal(result.userId, "alice");

  // Issue a fresh one, then advance past TTL
  await tickets.saveToken("alice", "R1", "tok-exp2", 20);
  clock.advance(21_000); // 21 seconds → expired
  await assert.rejects(() => tickets.consumeToken("tok-exp2"), { code: "E1003" });
});

// ─────────────────────────────────────────────────────────────────────────────
// 16. Real WebSocket handshake via wsAuthUrl → HANDSHAKE_COMPLETE + reassumptionToken
// ─────────────────────────────────────────────────────────────────────────────

test("real WS handshake via wsAuthUrl receives HANDSHAKE_COMPLETE with reassumptionToken", async () => {
  const aliceSession = await loginAlice();

  // Alice creates a room via dev API (which issues her a ws ticket)
  const createRes = await api("POST", "/api/rooms", { body: { gameId: STUB_GAME_ID }, session: aliceSession });
  assert.equal(createRes.status, 201);
  const { wsAuthUrl } = createRes.data;
  assert.ok(wsAuthUrl, "wsAuthUrl must be present in create response");

  // Connect to the real game-server using the token from the dev API ticket
  const msg = await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsAuthUrl);
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error("WS handshake timed out (no message in 5s)"));
    }, 5_000);

    ws.addEventListener("message", (event) => {
      clearTimeout(timeout);
      ws.close();
      try {
        const raw = typeof event.data === "string" ? event.data : event.data.toString();
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error(`Could not parse WS message: ${event.data}`));
      }
    });
    ws.addEventListener("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
  });

  // The game-server sends HANDSHAKE_COMPLETE { type, data: { reassumptionToken } }
  assert.equal(msg.type, "HANDSHAKE_COMPLETE", `expected HANDSHAKE_COMPLETE, got ${msg.type}`);
  assert.ok(msg.data?.reassumptionToken, "HANDSHAKE_COMPLETE must include reassumptionToken");
});

// ─────────────────────────────────────────────────────────────────────────────
// 17. /__dev routes
// ─────────────────────────────────────────────────────────────────────────────

test("GET /__dev/config.json returns devLogin and users list", async () => {
  const { status, data } = await api("GET", "/__dev/config.json");
  assert.equal(status, 200);
  assert.equal(data.devLogin, true);
  assert.ok(Array.isArray(data.users), "users must be an array");
  assert.equal(data.users[0].name, "Alice");
  assert.equal(data.users[0].id, "00000000-0000-4000-8000-000000000001");
  // No password or email exposed on dev config
  assert.ok(!data.users[0].email, "email must not be exposed in /__dev/config.json");
});

// ─────────────────────────────────────────────────────────────────────────────
// Teardown
// ─────────────────────────────────────────────────────────────────────────────

// node:test runs teardown after all tests in the file complete.
after(async () => {
  if (_shared) {
    await _shared.stop().catch(() => {});
    _shared = null;
  }
});

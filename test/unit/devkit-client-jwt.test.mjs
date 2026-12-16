import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { WebSocket } from "../../apps/game-server/node_modules/ws/wrapper.mjs";
import { createGameServer } from "../../apps/game-server/src/createGameServer.js";
import { createWorker } from "../../apps/game-server/src/workers/createWorker.js";
import { createMemoryBus } from "../../apps/game-server/src/bus/MemoryBus.js";
import { CatalogUtils } from "../../apps/game-server/src/gameCatalogScripts/catalogUtils.js";
import { MemoryRoomStore } from "../../packages/data/memory/MemoryRoomStore.js";
import { MemoryReconnectTokens } from "../../packages/data/memory/MemoryReconnectTokens.js";
import { MemoryGameStateRepo } from "../../packages/data/memory/MemoryGameStateRepo.js";
import { MemoryWsTickets } from "../../packages/data/memory/MemoryWsTickets.js";
import { buildServer } from "../../packages/dev-kit/src/game/buildServer.js";
import {
  createGameServerClient,
  signWsJoinToken,
  verifyWsJoinToken,
  MemoryCommandStream,
  ObservableStreamPublisher,
} from "../../packages/dev-kit/src/index.js";

const require = createRequire(new URL("../../apps/game-server/package.json", import.meta.url));
const jwt = require("jsonwebtoken");

const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
};

test("signWsJoinToken / verifyWsJoinToken interoperates with standard HS256 JWTs and rejects tampering/expiry", () => {
  const secret = "test-ws-secret-123";
  const token = signWsJoinToken({ secret, userId: "alice", roomId: "ROOM01", ttlSec: 20, nowSec: 1000 });
  const verified = verifyWsJoinToken(token, secret, { nowSec: 1010 });
  assert.equal(verified.userId, "alice");
  assert.equal(verified.roomId, "ROOM01");

  // Standard jsonwebtoken package compatibility
  const externalJwt = jwt.sign({ sub: "bob", roomId: "ROOM01" }, secret, { algorithm: "HS256", expiresIn: 20 });
  const verifiedExternal = verifyWsJoinToken(externalJwt, secret);
  assert.equal(verifiedExternal.userId, "bob");
  assert.equal(verifiedExternal.roomId, "ROOM01");

  assert.throws(() => verifyWsJoinToken(token, secret, { nowSec: 1020 }), { code: "E1003" });
  assert.throws(() => verifyWsJoinToken(token, "wrong-secret", { nowSec: 1010 }), { code: "E1003" });
  assert.throws(() => verifyWsJoinToken("not.a.jwt", secret), { code: "E1003" });
});

test("GameServerClient + stateless JWT WS auth drives a full 2-player match and receives game.finished without Redis", async (t) => {
  const tmpDir = await fs.mkdtemp(path.resolve("test/.devkit-jwt-"));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const chessManifest = JSON.parse(await fs.readFile(path.resolve("games/chess-classic/manifest.json"), "utf8"));
  await buildServer({ gameDir: path.resolve("games/chess-classic"), outDir: path.join(tmpDir, "chess/server") });

  const catalogUtils = new CatalogUtils({
    [chessManifest.gameId]: {
      latestVersion: chessManifest.version,
      status: "ENABLED",
      trustLevel: "trusted",
      displayName: chessManifest.displayName,
      executionModel: "sync_state",
      minPlayers: 2,
      maxPlayers: 2,
      versions: { [chessManifest.version]: { manifest: chessManifest, serverEntry: "chess/server/index.js" } },
    },
  });

  const secret = "local-dev-jwt-secret";
  const bus = createMemoryBus({ machineId: "devkit", workerId: "worker-0" });
  const roomStore = new MemoryRoomStore();
  const reconnectTokens = new MemoryReconnectTokens();
  const publisher = new ObservableStreamPublisher();

  // Note: intentionally omit wsTickets to prove pure stateless Option 3 JWT works end-to-end.
  const gameServer = createGameServer(
    { port: 0, machineId: "devkit", transportMode: "websocket", watchTransportConfig: false, wsAuthSecret: secret },
    { bus: bus.main, roomStore, reconnectTokens, publisher, catalogUtils },
  );
  const worker = createWorker({
    machineId: "devkit",
    workerId: "worker-0",
    bus: bus.worker,
    gameStateRepo: new MemoryGameStateRepo(),
    publisher,
    catalogUtils,
    gamesDir: tmpDir,
  });

  await gameServer.start();
  await worker.start();
  t.after(async () => {
    await worker.stop();
    await gameServer.stop();
  });

  const client = createGameServerClient({
    mode: "memory",
    wsAuthSecret: secret,
    gameServer,
    roomStore,
    streamPublisher: publisher,
  });
  await client.start();
  t.after(() => client.stop());

  const finishedEvents = [];
  await client.onEvent("game.finished", (event) => finishedEvents.push(event));

  // Invalid JWT rejected at WS upgrade (HTTP 401)
  const badUrl = `ws://127.0.0.1:${gameServer.port}/ws?token=${signWsJoinToken({ secret: "wrong", userId: "alice", roomId: "X" })}`;
  await assert.rejects(
    new Promise((resolve, reject) => {
      const ws = new WebSocket(badUrl);
      ws.on("open", () => { ws.terminate(); resolve(); });
      ws.on("error", reject);
      ws.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    }),
    /HTTP 401|401/,
  );

  // Create room & connect both players using JWT join URLs
  const created = await client.createRoom({ gameId: chessManifest.gameId, userId: "alice" });
  const bobJoin = await client.mintJoinUrl({ roomId: created.roomId, userId: "bob" });

  const connectWs = async (url) => {
    const ws = new WebSocket(url);
    const messages = [];
    ws.on("message", (raw) => messages.push(JSON.parse(raw)));
    t.after(() => ws.terminate());
    const hs = await until(() => messages.find((m) => m.type === "HANDSHAKE_COMPLETE"));
    return {
      ws,
      messages,
      reassumptionToken: hs.data.reassumptionToken,
      send: (type, data = {}) => ws.send(JSON.stringify({ type, data, sequence: 0, timestamp: Date.now() })),
    };
  };

  const aliceWs = await connectWs(created.wsAuthUrl);
  const bobWs = await connectWs(bobJoin.wsAuthUrl);

  aliceWs.send("START_MATCH");
  await until(() => bobWs.messages.some((m) => m.type === "MATCH_JOINED"));

  // Play Fool's Mate -> match ends & triggers game.finished on developer's client.onEvent
  const moves = [
    [aliceWs, 1, "f2", "f3"],
    [bobWs, 1, "e7", "e5"],
    [aliceWs, 2, "g2", "g4"],
    [bobWs, 2, "d8", "h4"],
  ];
  for (const [who, seq, from, to] of moves) {
    who.send("SEND_ACTION", { actionId: `m-${seq}`, sequence: seq, payload: { from, to } });
    await until(() => who.messages.some((m) => m.type === "ACTION_RESULT" && m.data.sequence === seq && m.data.accepted));
  }

  const ended = await until(() => finishedEvents[0]);
  assert.equal(ended.matchId, created.roomId);
  assert.equal(ended.result.winnerId, "bob");
  assert.equal(ended.result.reason, "checkmate");
});

test("UpgradeHandler keeps single-use ticket fallback alongside JWT and supports reconnect tokens", async (t) => {
  const secret = "coexist-secret";
  const bus = createMemoryBus({ machineId: "devkit", workerId: "worker-0" });
  const roomStore = new MemoryRoomStore();
  const wsTickets = new MemoryWsTickets();
  const reconnectTokens = new MemoryReconnectTokens();
  const catalogUtils = new CatalogUtils({
    g1: { gameId: "g1", latestVersion: "1.0.0", status: "ENABLED", minPlayers: 1, maxPlayers: 2, versions: { "1.0.0": {} } },
  });
  const gameServer = createGameServer(
    { port: 0, machineId: "devkit", transportMode: "websocket", watchTransportConfig: false, wsAuthSecret: secret },
    { bus: bus.main, roomStore, wsTickets, reconnectTokens, catalogUtils },
  );
  await gameServer.start();
  t.after(() => gameServer.stop());

  const { data: room } = await gameServer.commands.execute({ command: "CREATE_ROOM", userId: "alice", payload: { gameId: "g1" } });
  await wsTickets.saveToken("alice", room.roomId, "opaque-ticket-1", 20);
  const ws = new WebSocket(`ws://127.0.0.1:${gameServer.port}/ws?token=opaque-ticket-1`);
  const msgs = [];
  ws.on("message", (raw) => msgs.push(JSON.parse(raw)));
  t.after(() => ws.terminate());
  const hs = await until(() => msgs.find((m) => m.type === "HANDSHAKE_COMPLETE"));
  assert.ok(hs.data.reassumptionToken);
  ws.terminate();

  // Reconnect with server-owned ?resume=... token
  const ws2 = new WebSocket(`ws://127.0.0.1:${gameServer.port}/ws?resume=${hs.data.reassumptionToken}`);
  const msgs2 = [];
  ws2.on("message", (raw) => msgs2.push(JSON.parse(raw)));
  t.after(() => ws2.terminate());
  const hs2 = await until(() => msgs2.find((m) => m.type === "HANDSHAKE_COMPLETE"));
  assert.notEqual(hs2.data.reassumptionToken, hs.data.reassumptionToken);
});

test("MemoryCommandStream deduplicates by requestId and scopes getResult to sender", async () => {
  let runs = 0;
  const stream = new MemoryCommandStream();
  stream.registerMachine("m1", {
    execute: async ({ payload }) => {
      runs++;
      return { ok: true, data: { roomId: "R1", echo: payload } };
    },
  });

  const r1 = await stream.send({ command: "CREATE_ROOM", userId: "alice", payload: { gameId: "g1" }, requestId: "req-1" });
  const r2 = await stream.send({ command: "CREATE_ROOM", userId: "alice", payload: { gameId: "g1" }, requestId: "req-1" });
  assert.equal(runs, 1);
  assert.deepEqual(r1, r2);
  assert.equal((await stream.getResult("req-1", "alice")).data.roomId, "R1");
  assert.equal(await stream.getResult("req-1", "bob"), null);
});

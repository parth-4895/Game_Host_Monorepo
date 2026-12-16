import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { WebSocket } from "../../apps/game-server/node_modules/ws/wrapper.mjs";
import { createMemoryBus } from "../../apps/game-server/src/bus/MemoryBus.js";
import {
  startLayer,
  startApiLayer,
  startGameServerLayer,
  startWorkerLayer,
  MemoryCommandStream,
  resolvePort,
} from "../../packages/dev-kit/src/index.js";

const until = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting");
};

async function jsonReq(base, route, session, body) {
  const res = await fetch(`${base}${route}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "content-type": "application/json",
      ...(session ? { "x-session": session } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test("resolvePort fails with E9103 when occupied in fixed mode and falls back in auto mode", async (t) => {
  const blocker = http.createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => blocker.close(r)));
  const busyPort = blocker.address().port;

  await assert.rejects(resolvePort(busyPort, { auto: false }), { code: "E9103" });
  const freePort = await resolvePort(busyPort, { auto: true });
  assert.notEqual(freePort, busyPort);
  assert.ok(freePort > busyPort);
});

test("startLayer(all) supports split topology over loopback bridge with auto-port and JWT auth", async (t) => {
  const blocker = http.createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => blocker.close(r)));
  const busyPort = blocker.address().port;

  const runtime = await startLayer("all", {
    gameDir: path.resolve("games/chess-classic"),
    topology: "split",
    store: "memory",
    port: busyPort,
    autoPort: true,
    wsAuthSecret: "split-mode-secret",
  });
  t.after(() => runtime.stop());

  assert.equal(runtime.topology, "split");
  assert.notEqual(runtime.api.port, busyPort);
  assert.match(runtime.wsUrl, /^ws:\/\/127\.0\.0\.1:\d+$/);

  const a = (await jsonReq(runtime.apiUrl, "/host/session/dev-login", null, { name: "Alice" })).data.session;
  const b = (await jsonReq(runtime.apiUrl, "/host/session/dev-login", null, { name: "Bob" })).data.session;

  const roomRes = await jsonReq(runtime.apiUrl, "/api/rooms", a, { gameId: runtime.worker.manifest.gameId });
  assert.equal(roomRes.status, 201);
  // JWT join URL (3 dot-separated parts)
  const token = new URL(roomRes.data.wsAuthUrl).searchParams.get("token");
  assert.equal(token.split(".").length, 3);

  const ticketRes = await jsonReq(runtime.apiUrl, `/api/rooms/${roomRes.data.roomId}/ticket`, b, {});
  assert.equal(ticketRes.status, 200);

  const connect = async (url) => {
    const ws = new WebSocket(url);
    const msgs = [];
    ws.on("message", (raw) => msgs.push(JSON.parse(raw)));
    t.after(() => ws.terminate());
    await until(() => msgs.some((m) => m.type === "HANDSHAKE_COMPLETE"));
    return { ws, msgs, send: (type, data = {}) => ws.send(JSON.stringify({ type, data, sequence: 0, timestamp: Date.now() })) };
  };

  const alice = await connect(roomRes.data.wsAuthUrl);
  const bob = await connect(ticketRes.data.wsAuthUrl);
  alice.send("START_MATCH");
  await until(() => bob.msgs.some((m) => m.type === "MATCH_JOINED"));
  alice.send("SEND_ACTION", { actionId: "m1", sequence: 1, payload: { from: "e2", to: "e4" } });
  await until(() => bob.msgs.some((m) => m.type === "MATCH_STATE_UPDATE" && m.data.gameState.moveCount === 1));
});

test("API and game-server layers boot using only manifest.json without server source", async (t) => {
  const manifestOnlyDir = await fs.mkdtemp(path.resolve("test/.manifest-only-"));
  t.after(() => fs.rm(manifestOnlyDir, { recursive: true, force: true }));
  await fs.copyFile(path.resolve("games/chess-classic/manifest.json"), path.join(manifestOnlyDir, "manifest.json"));
  const manifest = JSON.parse(await fs.readFile(path.join(manifestOnlyDir, "manifest.json"), "utf8"));

  const bus = createMemoryBus({ machineId: "m-sep", workerId: "w-sep" });
  const commandStream = new MemoryCommandStream();
  const gs = await startGameServerLayer({
    manifestPath: path.join(manifestOnlyDir, "manifest.json"),
    store: "memory",
    port: "auto",
    machineId: "m-sep",
    bus: bus.main,
    wsAuthSecret: "sep-secret",
    commandStream,
  });
  t.after(() => gs.stop());

  const worker = await startWorkerLayer({
    gameDir: path.resolve("games/chess-classic"),
    store: "memory",
    machineId: "m-sep",
    workerId: "w-sep",
    bus: bus.worker,
    commandStream,
  });
  t.after(() => worker.stop());

  const api = await startApiLayer({
    manifestPath: path.join(manifestOnlyDir, "manifest.json"),
    store: "memory",
    port: "auto",
    wsAuthSecret: "sep-secret",
    roomStore: gs.gameServer.roomStore,
    commandStream,
  });
  t.after(() => api.stop());

  const alice = (await jsonReq(api.apiUrl, "/host/session/dev-login", null, { name: "Alice" })).data.session;
  const created = await jsonReq(api.apiUrl, "/api/rooms", alice, { gameId: manifest.gameId });
  assert.equal(created.status, 201);
  assert.equal(created.data.machineId, "m-sep");

  // Verify guardrail rejects remote/LAN memory mode for game-server/worker
  await assert.rejects(
    startLayer("game-server", { manifestPath: path.join(manifestOnlyDir, "manifest.json"), store: "memory", lan: true }),
    { code: "E9106" },
  );

  assert.ok(gs.port > 0);
  assert.equal(worker.manifest.gameId, manifest.gameId);
  assert.ok(api.port > 0);
});

test("startLayer(all) runs async game model end-to-end cleanly", async (t) => {
  const runtime = await startLayer("all", {
    gameDir: path.resolve("apps/game-server/games/async-tic-tac-toe/1.0.0"),
    topology: "single",
    store: "memory",
    port: "auto",
  });
  t.after(() => runtime.stop());

  assert.equal(runtime.gameServer, null);
  const a = (await jsonReq(runtime.apiUrl, "/host/session/dev-login", null, { name: "Alice" })).data.session;
  const created = await jsonReq(runtime.apiUrl, "/api/async-games", a, {
    gameId: runtime.worker.manifest.gameId,
    opponentIds: ["00000000-0000-4000-8000-000000000002"],
  });
  assert.equal(created.status, 201);
  const moved = await jsonReq(runtime.apiUrl, `/api/async-games/${created.data.matchId}/moves`, a, {
    move: { cell: 4 },
    expectedVersion: 0,
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.version, 1);

  await assert.rejects(
    startLayer("game-server", { manifestPath: path.resolve("games/chess-classic/manifest.json"), store: "redis" }),
    { code: "E9106" },
  );
});

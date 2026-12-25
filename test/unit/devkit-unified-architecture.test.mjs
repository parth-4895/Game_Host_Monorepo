import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { WebSocket } from "../../apps/game-server/node_modules/ws/wrapper.mjs";
import {
  createStandaloneGameServer,
  createGameServerClient,
  createGameClient,
  IframeClient,
  initGame,
  buildGame,
  validateArtifact,
} from "../../packages/dev-kit/src/index.js";

const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
};

test("createStandaloneGameServer + HTTP/SSE bridge + direct GameClient + auto-resume (zero Redis)", async (t) => {
  const server = await createStandaloneGameServer({
    gameDir: path.resolve("examples/tic-tac-toe"),
    port: "auto",
    store: "memory",
    bridgeToken: "secret-bridge-tok",
    wsAuthSecret: "secret-jwt-tok",
    watchFiles: false,
  });
  t.after(() => server.stop());

  assert.ok(server.bridgeUrl.startsWith("http://127.0.0.1:"));

  // Unauthorized bridge call rejects with 401
  const unauthRes = await fetch(`${server.bridgeUrl}/bridge/v1/health`);
  assert.equal(unauthRes.status, 401);

  const client = createGameServerClient({
    url: server.bridgeUrl,
    bridgeToken: "secret-bridge-tok",
    wsAuthSecret: "secret-jwt-tok",
  });
  t.after(() => client.stop());

  const h = await client.health();
  assert.equal(h.status, "ok");

  const received = [];
  const unsub = await client.onEvent("game.finished", (payload, _id, stream) => {
    received.push({ stream, payload });
  });
  t.after(() => unsub());

  const r1 = await client.createRoom({
    gameId: server.manifest.gameId,
    userId: "00000000-0000-4000-8000-000000000001",
  });
  const r2 = await client.mintJoinUrl({
    roomId: r1.roomId,
    userId: "00000000-0000-4000-8000-000000000002",
  });

  const p1 = createGameClient({ WebSocket });
  const p2 = createGameClient({ WebSocket });
  t.after(() => {
    p1.close();
    p2.close();
  });

  await p1.connect(r1.wsAuthUrl);
  await p2.connect(r2.wsAuthUrl);

  const joined = await p1.startMatch();
  assert.equal(joined.playerIds.length, 2);

  // Drop p1 WebSocket and verify automatic ?resume= recovery + snapshot delivery
  const reconnected = new Promise((resolve) => p1.on("RECONNECTED", resolve));
  p1.simulateDisconnect();
  await reconnected;

  const endPromise = new Promise((resolve) => p2.on("MATCH_ENDED", resolve));
  await p1.sendAction({ cell: 0 });
  await p2.sendAction({ cell: 3 });
  await p1.sendAction({ cell: 1 });
  await p2.sendAction({ cell: 4 });
  await p1.sendAction({ cell: 2 });

  const ended = await endPromise;
  assert.equal(ended.result.winnerId, "00000000-0000-4000-8000-000000000001");

  const ev = await until(() => received.find((e) => e.stream === "game.finished"));
  assert.equal(ev.payload.matchId, r1.roomId);
  assert.equal(ev.payload.result.reason, "line");
});

test("bridge rejects unauthenticated remote binding (--lan / 0.0.0.0 without --bridge-token)", async () => {
  await assert.rejects(
    createStandaloneGameServer({
      gameDir: path.resolve("examples/tic-tac-toe"),
      store: "redis",
      redisUrl: "redis://127.0.0.1:6379",
      bind: "0.0.0.0",
      bridgeToken: null,
    }),
    { code: "E9106" },
  );
});

test("IframeClient and GameClient(mode: 'iframe') speak postMessage ConsoleSDK frames", async (t) => {
  const prevWin = globalThis.window;
  const listeners = new Set();
  const postedToParent = [];
  const fakeParent = {
    postMessage(msg) {
      postedToParent.push(msg);
      const [opcode, data] = msg;
      if (opcode === 0) {
        queueMicrotask(() => {
          for (const fn of listeners) {
            fn({ origin: "*", source: fakeParent, data: [1, { evt: "READY", data: { player: { userId: "u1" } } }] });
          }
        });
      } else if (opcode === 1 && data.cmd === "CREATE_ROOM") {
        queueMicrotask(() => {
          for (const fn of listeners) {
            fn({ origin: "*", source: fakeParent, data: [1, { nonce: data.nonce, data: { roomId: "ABC123", roomCode: "ABC123" } }] });
          }
        });
      }
    },
  };

  globalThis.window = {
    parent: fakeParent,
    opener: null,
    location: { search: "?frameId=f-1&token=t-1" },
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  };
  t.after(() => {
    globalThis.window = prevWin;
  });

  const iframeClient = createGameClient({ gameId: "g-1", mode: "auto" });
  assert.equal(iframeClient.mode, "iframe");
  const ready = await iframeClient.ready();
  assert.equal(ready.player.userId, "u1");
  const created = await iframeClient.createRoom({ isPrivate: true });
  assert.equal(created.roomCode, "ABC123");
  iframeClient.close();
  assert.ok(postedToParent.some((m) => m[0] === 0 && m[1].frameId === "f-1"));
  assert.ok(new IframeClient("g-1") instanceof IframeClient);
});

test("initGame creates a valid external project and refuses overwriting without --force", async (t) => {
  const dir = await fs.mkdtemp(path.resolve("test/.devkit-init-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const created = await initGame({ dir, name: "Rocket Duel", withApi: true });
  assert.equal(created.displayName, "Rocket Duel");
  assert.ok(created.created.includes("api-server.mjs"));
  assert.ok(created.created.includes("dist/index.html"));

  const releaseDir = path.join(dir, "release-out");
  await buildGame({ gameDir: dir, outDir: releaseDir });
  const report = await validateArtifact({ directory: releaseDir });
  assert.equal(report.manifest.displayName, "Rocket Duel");
  assert.ok(report.files.some((f) => f.path === "server/context.js"));

  await assert.rejects(initGame({ dir }), /already exists/);
});

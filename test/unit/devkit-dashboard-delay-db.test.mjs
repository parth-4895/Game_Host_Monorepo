import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { WebSocket } from "../../apps/game-server/node_modules/ws/wrapper.mjs";
import {
  startLayer,
  createDelayController,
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

test("createDelayController preserves FIFO order on WS edge and clears timers on close", async () => {
  const controller = createDelayController({ delayMs: 60 });
  const listeners = new Map();
  const sent = [];
  const received = [];
  const fakeWs = {
    readyState: 1,
    send: (msg) => sent.push(msg),
    on: (ev, fn) => {
      const set = listeners.get(ev) ?? new Set();
      set.add(fn);
      listeners.set(ev, set);
    },
  };
  const emit = (ev, ...args) => {
    for (const fn of listeners.get(ev) ?? []) fn(...args);
  };

  controller.wrapSocket(fakeWs);
  fakeWs.on("message", (d) => received.push(d));

  fakeWs.send("out-1");
  emit("message", "in-1");
  controller.setDelayMs(0);
  fakeWs.send("out-2");
  emit("message", "in-2");

  // Neither has fired immediately because out-1 / in-1 still hold the queue head.
  assert.deepEqual(sent, []);
  assert.deepEqual(received, []);

  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(sent, ["out-1", "out-2"]);
  assert.deepEqual(received, ["in-1", "in-2"]);

  // Close cancels pending queued messages.
  controller.setDelayMs(100);
  fakeWs.send("out-cancelled");
  emit("message", "in-cancelled");
  emit("close");
  await new Promise((r) => setTimeout(r, 130));
  assert.deepEqual(sent, ["out-1", "out-2"]);
  assert.deepEqual(received, ["in-1", "in-2"]);
});

test("Settings Dashboard serves HTML/CSS/JS, updates global delayMs live on WS + HTTP, and streams DB events to user adapter file", async (t) => {
  const tmpDir = await fs.mkdtemp(path.resolve("test/.devkit-dash-db-"));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  const adapterFile = path.join(tmpDir, "custom-db.mjs");
  const persistedLog = path.join(tmpDir, "persisted-events.json");
  await fs.writeFile(
    adapterFile,
    `import fs from 'node:fs';
const logPath = ${JSON.stringify(persistedLog)};
const asyncMatches = new Map();
export async function onEvent(stream, payload) {
  const existing = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : [];
  existing.push({ stream, payload });
  fs.writeFileSync(logPath, JSON.stringify(existing));
}
export default {
  onEvent,
  asyncGames: {
    async create(m) {
      const match = { ...m, matchId: 'custom-async-1', version: 0, moveCount: 0, resignedIds: [], winnerIds: [], status: 'active', createdAt: Date.now(), updatedAt: Date.now(), completedAt: null };
      asyncMatches.set(match.matchId, structuredClone(match));
      return structuredClone(match);
    },
    async get(id) { return asyncMatches.has(id) ? structuredClone(asyncMatches.get(id)) : null; },
    async updateIfVersion(id, expectedVersion, fields) {
      const cur = asyncMatches.get(id);
      if (!cur || cur.version !== expectedVersion) return null;
      const next = { ...cur, ...fields, updatedAt: Date.now() };
      asyncMatches.set(id, structuredClone(next));
      return structuredClone(next);
    },
  },
};
`,
  );

  // 1. Sync-state + Settings Dashboard + global delay + DB event streaming
  const runtime = await startLayer("all", {
    gameDir: path.resolve("games/chess-classic"),
    port: "auto",
    store: "memory",
    topology: "single",
    wsAuthSecret: "dash-jwt-secret",
    dbAdapter: adapterFile,
    delayMs: 0,
  });
  t.after(() => runtime.stop());

  const html = await fetch(runtime.url);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /Game Host Dev-Kit Settings/);

  const css = await fetch(`${runtime.url}/dashboard.css`);
  assert.equal(css.status, 200);
  const js = await fetch(`${runtime.url}/dashboard.js`);
  assert.equal(js.status, 200);

  const settings0 = await (await fetch(`${runtime.url}/__dev/settings`)).json();
  assert.equal(settings0.delayMs, 0);
  assert.equal(settings0.transport, "websocket");
  assert.equal(settings0.wsAuthMode, "jwt");

  const health = await (await fetch(`${runtime.url}/__dev/health`)).json();
  assert.equal(health.status, "ok");

  // Login + join 2 WS players
  const call = async (route, session, body, method = body === undefined ? "GET" : "POST") => {
    const r = await fetch(`${runtime.url}${route}`, {
      method,
      headers: { "content-type": "application/json", ...(session ? { "x-session": session } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };

  const a = (await call("/host/session/dev-login", null, { name: "Alice" })).data.session;
  const b = (await call("/host/session/dev-login", null, { name: "Bob" })).data.session;
  const room = (await call("/api/rooms", a, { gameId: runtime.worker.manifest.gameId })).data;
  const ticketB = (await call(`/api/rooms/${room.roomId}/ticket`, b, {})).data;

  const connect = async (url) => {
    const ws = new WebSocket(url);
    const msgs = [];
    ws.on("message", (raw) => msgs.push(JSON.parse(raw)));
    t.after(() => ws.terminate());
    await until(() => msgs.some((m) => m.type === "HANDSHAKE_COMPLETE"));
    return { ws, msgs, send: (type, data = {}) => ws.send(JSON.stringify({ type, data, sequence: 0, timestamp: Date.now() })) };
  };

  const alice = await connect(room.wsAuthUrl);
  const bob = await connect(ticketB.wsAuthUrl);
  alice.send("START_MATCH");
  await until(() => bob.msgs.some((m) => m.type === "MATCH_JOINED"));

  // Update global delayMs live to 75ms via PATCH /__dev/settings (so WS RTT becomes >= ~140ms)
  const patched = await call("/__dev/settings", null, { delayMs: 75 }, "PATCH");
  assert.equal(patched.status, 200);
  assert.equal(patched.data.delayMs, 75);

  const t0 = performance.now();
  alice.send("SEND_ACTION", { actionId: "m1", sequence: 1, payload: { from: "f2", to: "f3" } });
  await until(() => alice.msgs.some((m) => m.type === "ACTION_RESULT" && m.data.sequence === 1));
  const delayedWsMs = performance.now() - t0;
  assert.ok(delayedWsMs >= 130, `Expected >= 130ms round-trip with 75ms static delay, got ${delayedWsMs.toFixed(1)}ms`);

  // Check HTTP API also reflects global 75ms delay while /__dev/settings remains immediate
  const tHttp0 = performance.now();
  await call("/api/users/getUser", a);
  const delayedHttpMs = performance.now() - tHttp0;
  assert.ok(delayedHttpMs >= 65, `Expected >= 65ms HTTP delay, got ${delayedHttpMs.toFixed(1)}ms`);

  // Reset delay to 0ms and finish Fool's Mate to verify DB adapter receives game.finished
  await call("/__dev/settings", null, { delayMs: 0 }, "PATCH");
  for (const [who, seq, from, to] of [
    [bob, 1, "e7", "e5"],
    [alice, 2, "g2", "g4"],
    [bob, 2, "d8", "h4"],
  ]) {
    who.send("SEND_ACTION", { actionId: `m-${seq}`, sequence: seq, payload: { from, to } });
    await until(() => who.msgs.some((m) => m.type === "ACTION_RESULT" && m.data.sequence === seq));
  }

  const savedEvents = await until(async () => {
    const exists = await fs.access(persistedLog).then(() => true, () => false);
    if (!exists) return null;
    const rows = JSON.parse(await fs.readFile(persistedLog, "utf8"));
    return rows.some((r) => r.stream === "game.finished") ? rows : null;
  });
  assert.ok(savedEvents.some((r) => r.stream === "game.finished" && r.payload.result.winnerId === "00000000-0000-4000-8000-000000000002"));

  // 2. Async game using custom DB repo override from the same adapter file
  const asyncRuntime = await startLayer("all", {
    gameDir: path.resolve("apps/game-server/games/async-tic-tac-toe/1.0.0"),
    port: "auto",
    dbAdapter: adapterFile,
  });
  t.after(() => asyncRuntime.stop());
  const aa = (await (await fetch(`${asyncRuntime.url}/host/session/dev-login`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Alice" }),
  })).json()).session;
  const createdAsync = await (await fetch(`${asyncRuntime.url}/api/async-games`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-session": aa },
    body: JSON.stringify({ gameId: asyncRuntime.worker.manifest.gameId, opponentIds: ["00000000-0000-4000-8000-000000000002"] }),
  })).json();
  assert.equal(createdAsync.matchId, "custom-async-1");
});

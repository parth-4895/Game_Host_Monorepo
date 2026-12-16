import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "../../apps/game-server/node_modules/ws/wrapper.mjs";
import Redis from "../../packages/data/node_modules/ioredis/built/index.js";
import { startLayer } from "../../packages/dev-kit/src/layers/startLayer.js";
import { getPool, ensureSchema, closePool } from "./db/postgres-adapter.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const redisUrl = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const dbAdapterPath = path.join(__dirname, "db/postgres-adapter.mjs");
const wsAuthSecret = process.env.WS_AUTH_SECRET ?? "ttt-redis-postgres-jwt-secret";

const until = async (pred, label, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const val = await pred();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

async function jsonPost(url, session, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(session ? { "x-session": session } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

await ensureSchema();
const pgPool = getPool();
const redisCheck = new Redis(redisUrl, { maxRetriesPerRequest: 2 });

console.log("[run-redis-postgres] Starting Tic-Tac-Toe (split topology, store=redis, WebSocket + JWT + Postgres)...");
const runtime = await startLayer("all", {
  gameDir: __dirname,
  store: "redis",
  topology: "split",
  redisUrl,
  busRedisUrl: redisUrl,
  workerId: "ttt-worker-1",
  dbAdapter: dbAdapterPath,
  wsAuthSecret,
  port: "auto",
});

const sockets = [];
const connectWs = async (wsAuthUrl) => {
  const ws = new WebSocket(wsAuthUrl);
  const messages = [];
  ws.on("message", (buf) => messages.push(JSON.parse(buf.toString())));
  sockets.push(ws);
  await until(() => messages.some((m) => m.type === "HANDSHAKE_COMPLETE"), "HANDSHAKE_COMPLETE");
  return {
    ws,
    messages,
    send: (type, data = {}, sequence = 0) =>
      ws.send(JSON.stringify({ type, data, sequence, timestamp: Date.now() })),
  };
};

try {
  const { data: aliceLogin } = await jsonPost(`${runtime.apiUrl}/host/session/dev-login`, null, { name: "Alice" });
  const { data: bobLogin } = await jsonPost(`${runtime.apiUrl}/host/session/dev-login`, null, { name: "Bob" });

  const roomRes = await jsonPost(`${runtime.apiUrl}/api/rooms`, aliceLogin.session, {
    gameId: runtime.worker.manifest.gameId,
  });
  assert.equal(roomRes.status, 201);
  assert.equal(new URL(roomRes.data.wsAuthUrl).searchParams.get("token").split(".").length, 3);

  const ticketRes = await jsonPost(`${runtime.apiUrl}/api/rooms/${roomRes.data.roomId}/ticket`, bobLogin.session, {});
  assert.equal(ticketRes.status, 200);

  const alice = await connectWs(roomRes.data.wsAuthUrl);
  const bob = await connectWs(ticketRes.data.wsAuthUrl);

  alice.send("START_MATCH");
  const joined = await until(() => alice.messages.find((m) => m.type === "MATCH_JOINED"), "MATCH_JOINED");
  const matchId = joined.data.matchId;

  // Diagonal X win over WebSocket: X(0), O(3), X(4), O(6), X(8)
  for (const [player, seq, cell] of [
    [alice, 1, 0],
    [bob, 1, 3],
    [alice, 2, 4],
    [bob, 2, 6],
    [alice, 3, 8],
  ]) {
    player.send("SEND_ACTION", { actionId: "PLACE_MARK", sequence: seq, payload: { cell } }, seq);
    await until(
      () => bob.messages.some((m) => m.type === "MATCH_STATE_UPDATE" && m.data?.gameState?.board?.[cell] !== null),
      `move cell ${cell}`,
    );
  }

  const ended = await until(() => alice.messages.find((m) => m.type === "MATCH_ENDED"), "MATCH_ENDED");
  assert.equal(ended.data.result.winnerId, aliceLogin.user.id);

  const pgMatch = await until(async () => {
    const r = await pgPool.query("SELECT * FROM ttt_matches WHERE match_id = $1", [matchId]);
    return r.rows[0] ?? null;
  }, "PostgreSQL ttt_matches row");

  const pgEvents = await pgPool.query("SELECT stream_name, COUNT(*)::int AS cnt FROM ttt_events GROUP BY stream_name ORDER BY stream_name");
  const streamLengths = {
    "game.finished": await redisCheck.xlen("game.finished"),
    "match.completed": await redisCheck.xlen("match.completed"),
    "session.events": await redisCheck.xlen("session.events"),
  };

  assert.equal(pgMatch.winner_id, aliceLogin.user.id);
  assert.equal(pgMatch.move_count, 5);
  assert.equal(pgMatch.transport_used, "websocket");
  assert.ok(streamLengths["game.finished"] >= 1);

  console.log("[run-redis-postgres] Verified Redis stream lengths:", streamLengths);
  console.log("[run-redis-postgres] Verified PostgreSQL match row:", pgMatch.match_id, "winner:", pgMatch.winner_id, "moves:", pgMatch.move_count);
  console.log("[run-redis-postgres] Verified PostgreSQL event counts:", pgEvents.rows);
} finally {
  for (const ws of sockets) ws.terminate();
  await runtime.stop();
  redisCheck.disconnect();
  await closePool();
}

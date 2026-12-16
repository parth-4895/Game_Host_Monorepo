import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "../../apps/game-server/node_modules/ws/wrapper.mjs";
import { startLayer } from "../../packages/dev-kit/src/layers/startLayer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const until = async (pred, label = "condition", ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const val = await pred();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 20));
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

console.log("[run-normal] Starting Tic-Tac-Toe with dev-kit (store=memory, WebSocket only)...");
const runtime = await startLayer("all", {
  gameDir: __dirname,
  store: "memory",
  topology: "single",
  port: "auto",
  delayMs: 0,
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

  const ticketRes = await jsonPost(`${runtime.apiUrl}/api/rooms/${roomRes.data.roomId}/ticket`, bobLogin.session, {});
  assert.equal(ticketRes.status, 200);

  const alice = await connectWs(roomRes.data.wsAuthUrl);
  const bob = await connectWs(ticketRes.data.wsAuthUrl);

  alice.send("START_MATCH");
  await until(() => alice.messages.some((m) => m.type === "MATCH_JOINED"), "MATCH_JOINED (Alice)");
  await until(() => bob.messages.some((m) => m.type === "MATCH_JOINED"), "MATCH_JOINED (Bob)");

  // Top-row X win over WebSocket: X(0), O(3), X(1), O(4), X(2)
  for (const [player, seq, cell] of [
    [alice, 1, 0],
    [bob, 1, 3],
    [alice, 2, 1],
    [bob, 2, 4],
    [alice, 3, 2],
  ]) {
    player.send("SEND_ACTION", { actionId: "PLACE_MARK", sequence: seq, payload: { cell } }, seq);
    await until(
      () => alice.messages.some((m) => m.type === "MATCH_STATE_UPDATE" && m.data?.gameState?.board?.[cell] !== null),
      `move cell ${cell}`,
    );
  }

  const ended = await until(() => alice.messages.find((m) => m.type === "MATCH_ENDED"), "MATCH_ENDED");
  assert.equal(ended.data.result.winnerId, aliceLogin.user.id);
  assert.equal(ended.data.result.reason, "line");
  console.log("[run-normal] Match finished cleanly over WebSocket:", JSON.stringify(ended.data));
} finally {
  for (const ws of sockets) ws.terminate();
  await runtime.stop();
}

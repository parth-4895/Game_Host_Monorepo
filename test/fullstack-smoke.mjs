// full-stack smoke test: local supabase auth -> api (login, room, tickets) -> game-server main
// -> worker, with two players on the shell sdk (SocketManager + RtcTransport), playing one
// tic-tac-toe match. reports which transport carried what. needs the stack running
// (docs/SETUP.md: redis, local supabase, worker, game-server main, api)
//
//   SUPABASE_URL=http://127.0.0.1:54321 SERVICE_ROLE_KEY=<from `supabase status`> node test/fullstack-smoke.mjs
//
// env: API_URL (http://localhost:3000), GAME_SERVER_URL (http://localhost:3001, for /health),
//      GAME_ID (tic-tac-toe), SUPABASE_URL + SERVICE_ROLE_KEY (to create the two test users;
//      without them the users must already exist)
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const imp = (p) => import(pathToFileURL(p).href);

const API_URL = process.env.API_URL ?? "http://localhost:3000";
const GAME_SERVER_URL = process.env.GAME_SERVER_URL ?? "http://localhost:3001";
const GAME_ID = process.env.GAME_ID ?? "a81557c4-a456-447e-902f-a417a7a34242"; // tic-tac-toe 1.0.0
const USERS = {
  alice: { email: "alice@test.local", password: "alice-password-1" },
  bob: { email: "bob@test.local", password: "bob-password-1" },
};

const { RTCPeerConnection } = await imp(path.join(ROOT, "apps/game-server/node_modules/node-datachannel/dist/esm/polyfill/index.mjs"));
const { SocketManager } = await imp(path.join(ROOT, "apps/shell/src/socket/socketManager.js"));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(25);
  }
  throw new Error(`timeout waiting for ${what}`);
}

// ---------- users + login ----------
async function ensureUser({ email, password }) {
  const { SUPABASE_URL, SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) return;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!res.ok && res.status !== 422) throw new Error(`creating ${email}: ${res.status} ${await res.text()}`);
}

async function login({ email, password }) {
  const res = await fetch(`${API_URL}/api/auth/devs/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  if (!res.ok || !cookie) throw new Error(`login ${email}: ${res.status} ${await res.text()}`);
  return cookie;
}

async function apiPost(cookie, url, body) {
  const res = await fetch(`${API_URL}${url}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = await res.json().catch(() => ({}));
  // 202: the game-server was slow, poll the command result
  for (let i = 0; res.status === 202 && data.status === "pending" && i < 40; i++) {
    await wait(250);
    data = await (await fetch(`${API_URL}${data.resultUrl}`, { headers: { cookie } })).json();
  }
  if (res.status >= 400) throw new Error(`${url}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

// ---------- players ----------
function player(name, wsUrl) {
  const p = { name, received: [], via: { ws: {}, rtc: {} }, rtcState: "off", seq: 0 };
  p.socket = new SocketManager({
    wsUrl,
    onMessage: (msg, via = "ws") => {
      p.received.push(msg);
      p.via[via][msg.type] = (p.via[via][msg.type] ?? 0) + 1;
    },
    rtcOptions: { PeerConnection: RTCPeerConnection, onStateChange: (s) => (p.rtcState = s) },
  });
  p.has = (type) => p.received.some((m) => m.type === type);
  p.last = (type) => p.received.findLast((m) => m.type === type);
  p.send = (type, data) => p.socket.send({ type, sequence: 0, timestamp: Date.now(), data });
  p.move = (cell) => {
    const sequence = ++p.seq;
    p.socket.send({ type: "SEND_ACTION", sequence, timestamp: Date.now(), data: { actionId: `${name}-${sequence}`, sequence, payload: { cell } } });
  };
  p.socket.connect(null);
  return p;
}

// ---------- run ----------
const health = async () => (await fetch(`${GAME_SERVER_URL}/health`)).json();
const before = await health();
console.log(`game-server: transport mode ${before.transport?.mode}, workers ${Object.keys(before.workers ?? {}).join(", ") || "none"}`);

for (const u of Object.values(USERS)) await ensureUser(u);
const cookies = { alice: await login(USERS.alice), bob: await login(USERS.bob) };
console.log("logged in: alice, bob");

const room = await apiPost(cookies.alice, "/api/rooms", { gameId: GAME_ID });
const ticket = await apiPost(cookies.bob, `/api/rooms/${room.roomId}/ticket`);
console.log(`room ${room.roomId} (game ${room.gameId} v${room.gameVersion}) on ${room.wsUrl}`);

const alice = player("alice", room.wsAuthUrl);
const bob = player("bob", ticket.wsAuthUrl);
await until(() => alice.has("ROOM_JOINED") && bob.has("ROOM_JOINED"), 5000, "both joined");
// webrtc mode: wait for the channels (or for the refusal in websocket mode)
await until(() => [alice, bob].every((p) => ["ready", "disabled"].includes(p.rtcState)), 8000, "rtc settled");
console.log(`channels: alice ${alice.rtcState}, bob ${bob.rtcState}`);

alice.send("START_MATCH", {});
await until(() => alice.has("MATCH_JOINED") && bob.has("MATCH_JOINED"), 5000, "match joined");

// alice X: 0, 1, 2 wins; bob O: 3, 4 (the next move only after both boards show the last one)
for (const [p, cell] of [[alice, 0], [bob, 3], [alice, 1], [bob, 4], [alice, 2]]) {
  p.move(cell);
  await until(() => p.received.some((m) => m.type === "ACTION_RESULT" && m.data.sequence === p.seq), 5000, `${p.name} move ${cell}`);
  const result = p.last("ACTION_RESULT").data;
  if (!result.accepted) throw new Error(`${p.name} move ${cell} refused: ${result.errorCode}`);
  await until(() => [alice, bob].every((q) => q.last("MATCH_STATE_UPDATE")?.data.gameState.board[cell] !== null), 3000, `board shows ${cell}`);
}
await until(() => alice.has("MATCH_ENDED") && bob.has("MATCH_ENDED"), 5000, "match ended");
const ended = alice.last("MATCH_ENDED").data;
console.log(`match ended: ${ended.reason}, winner ${ended.result?.winnerId === alice.last("MATCH_JOINED").data.playerIds[0] ? "alice (X)" : ended.result?.winnerId}`);

for (const p of [alice, bob]) {
  const fmt = (o) => Object.entries(o).map(([k, v]) => `${k}×${v}`).join(" ") || "-";
  console.log(`${p.name}  via RTC: ${fmt(p.via.rtc)}\n${" ".repeat(p.name.length)}  via WS : ${fmt(p.via.ws)}`);
}
const after = await health();
console.log("game-server transport:", JSON.stringify(after.transport));

alice.socket.disconnect();
bob.socket.disconnect();
console.log("SMOKE TEST PASSED");
process.exit(0);

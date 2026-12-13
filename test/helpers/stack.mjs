// helpers for the stack tests (test/stack/): users + login through the api, rooms, tickets,
// and a small raw websocket client. needs the running stack (docs/SETUP.md sections 3-7).
//
// env: API_URL (http://localhost:3000), GAME_SERVER_URL (http://localhost:3001),
//      SUPABASE_URL + SERVICE_ROLE_KEY (create the test users; without them they must exist)
import { imp } from "./paths.mjs";

export const API_URL = process.env.API_URL ?? "http://localhost:3000";
export const GAME_SERVER_URL = process.env.GAME_SERVER_URL ?? "http://localhost:3001";
export const TTT = "a81557c4-a456-447e-902f-a417a7a34242";

const { default: WebSocket } = await imp("apps/game-server/node_modules/ws/wrapper.mjs");

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- stack ----------
export async function health() {
  return (await fetch(`${GAME_SERVER_URL}/health`)).json();
}

// call first in every stack test file: a clear message instead of a pile of ECONNREFUSED
export async function requireStack() {
  const problems = [];
  try {
    const h = await health();
    if (!Object.values(h.workers ?? {}).some((w) => w.status === "up")) problems.push("game-server has no worker up");
  } catch {
    problems.push(`game-server not reachable at ${GAME_SERVER_URL}`);
  }
  try {
    await fetch(`${API_URL}/api/rooms`, { method: "POST" });
  } catch {
    problems.push(`api not reachable at ${API_URL}`);
  }
  if (problems.length) {
    throw new Error(`stack not running (${problems.join("; ")}). Start it as in docs/SETUP.md sections 3-7.`);
  }
}

// ---------- users ----------
const users = new Map();
export async function user(name) {
  if (users.has(name)) return users.get(name);
  const email = `${process.env.TEST_USER_PREFIX ? process.env.TEST_USER_PREFIX + '-' : ''}${name}@test.local`;
  const password = `${name}-password-1`;
  const { SUPABASE_URL, SERVICE_ROLE_KEY } = process.env;
  if (SUPABASE_URL && SERVICE_ROLE_KEY) {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
      method: "POST",
      headers: { apikey: SERVICE_ROLE_KEY, authorization: `Bearer ${SERVICE_ROLE_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    if (!res.ok && res.status !== 422) throw new Error(`creating ${email}: ${res.status}`);
  }
  const res = await fetch(`${API_URL}/api/auth/devs/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login ${email}: ${res.status} (create the user or set SUPABASE_URL + SERVICE_ROLE_KEY)`);
  const body = await res.json();
  const u = { name, id: body.user.id, cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") };
  users.set(name, u);
  return u;
}

// -> { status, body }; a 202 (deferred command) is polled until it has a result
export async function api(u, method, url, body, headers = {}) {
  const res = await fetch(`${API_URL}${url}`, {
    method,
    headers: { ...(u ? { cookie: u.cookie } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  let status = res.status;
  let data = await res.json().catch(() => ({}));
  for (let i = 0; status === 202 && i < 40; i++) {
    await wait(250);
    const poll = await fetch(`${API_URL}${data.resultUrl}`, { headers: { cookie: u.cookie } });
    status = poll.status;
    data = await poll.json();
  }
  return { status, body: data };
}

export async function createRoom(host, gameId = TTT) {
  const { status, body } = await api(host, "POST", "/api/rooms", { gameId });
  if (status !== 201) throw new Error(`create room: ${status} ${JSON.stringify(body)}`);
  return body; // { roomId, wsAuthUrl, ... }
}

export async function ticket(u, roomId) {
  const { status, body } = await api(u, "POST", `/api/rooms/${roomId}/ticket`);
  if (status !== 200) throw new Error(`ticket: ${status} ${JSON.stringify(body)}`);
  return body.wsAuthUrl;
}

// ---------- websocket client ----------
// -> Client, or throws { status, code } when the upgrade is refused
export function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const client = new Client(ws);
    ws.once("open", () => resolve(client));
    ws.once("unexpected-response", (req, res) => {
      const err = new Error(`upgrade refused ${res.statusCode}`);
      err.status = res.statusCode;
      err.code = res.headers["x-error-code"];
      reject(err);
    });
    ws.once("error", (err) => reject(err));
  });
}

export class Client {
  constructor(ws) {
    this.ws = ws;
    this.messages = [];
    this.taken = new Set();
    this.seq = 0;
    this.closed = new Promise((resolve) => ws.once("close", (code, reason) => resolve({ code, reason: String(reason) })));
    ws.on("message", (raw) => this.messages.push(JSON.parse(raw)));
  }

  send(type, data = {}, sequence = 0) {
    this.ws.send(JSON.stringify({ type, sequence, timestamp: Date.now(), data }));
  }

  // tic-tac-toe move; sequence defaults to the next one of this client
  move(cell, sequence = ++this.seq) {
    this.send("SEND_ACTION", { actionId: `m${sequence}`, sequence, payload: { cell } }, sequence);
    return sequence;
  }

  // the first message of that type (and matching pred) not returned before
  async expect(type, pred = () => true, timeout = 5000) {
    const end = Date.now() + timeout;
    for (;;) {
      const i = this.messages.findIndex((m, k) => !this.taken.has(k) && m.type === type && pred(m.data));
      if (i !== -1) {
        this.taken.add(i);
        return this.messages[i].data;
      }
      if (Date.now() > end) {
        const seen = this.messages.map((m) => m.type).join(", ");
        throw new Error(`no ${type} within ${timeout}ms (received: ${seen || "nothing"})`);
      }
      await wait(20);
    }
  }

  // the result of this client's action with that sequence
  result(sequence, timeout) {
    return this.expect("ACTION_RESULT", (d) => d.sequence === sequence, timeout);
  }

  // true if a message of that type arrives within ms (for "must not happen" checks)
  async gets(type, pred = () => true, ms = 400) {
    try {
      await this.expect(type, pred, ms);
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.ws.close();
    return this.closed;
  }

  terminate() {
    this.ws.terminate();
  }
}

// two players in a fresh room, both connected -> { host, guest, a, b, roomId }
export async function twoPlayers(hostName = "alice", guestName = "bob") {
  const [host, guest] = [await user(hostName), await user(guestName)];
  const room = await createRoom(host);
  const a = await connect(room.wsAuthUrl);
  await a.expect("ROOM_JOINED");
  const b = await connect(await ticket(guest, room.roomId));
  await b.expect("ROOM_JOINED");
  return { host, guest, a, b, roomId: room.roomId };
}

// ... and a started match (host = X, moves first)
export async function startedMatch(hostName, guestName) {
  const p = await twoPlayers(hostName, guestName);
  p.a.send("START_MATCH");
  await p.a.expect("MATCH_JOINED");
  await p.b.expect("MATCH_JOINED");
  await p.a.expect("MATCH_STATE_UPDATE", (d) => d.sequence === 0);
  await p.b.expect("MATCH_STATE_UPDATE", (d) => d.sequence === 0);
  return p;
}

export function closeAll(...clients) {
  for (const c of clients) c?.ws.readyState === WebSocket.OPEN && c.ws.close();
}

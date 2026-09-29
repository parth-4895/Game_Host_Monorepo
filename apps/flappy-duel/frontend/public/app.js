// Flappy Duel web client.
//   login / rooms / tickets  -> platform api (through the frontend server's /api proxy)
//   the match                -> game-server, with the platform's client sdk (SocketManager):
//                               websocket always, plus a webrtc DataChannel when the server's
//                               transport mode is webrtc (the sdk negotiates it by itself)
// the client never decides anything: it sends flaps and draws the states the server sends.
import { SocketManager } from "/sdk/socketManager.js";
import { Renderer } from "/render.js";

const $ = (id) => document.getElementById(id);
const config = await (await fetch("/config")).json();

// ---------- session (per tab) ----------
const store = {
  get: (k) => { try { return JSON.parse(sessionStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
let session = store.get("flappy.session"); // { user: {id, email}, session }

async function api(method, url, body) {
  const call = (m, u, b) =>
    fetch(u, {
      method: m,
      headers: { "x-session": session?.session ?? "", ...(b ? { "content-type": "application/json" } : {}) },
      body: b ? JSON.stringify(b) : undefined,
    });
  let res = await call(method, url, body);
  let data = await res.json().catch(() => ({}));
  // 202: the game-server answers later, poll the command result
  for (let i = 0; res.status === 202 && i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    res = await call("GET", data.resultUrl ?? `/api/commands/${data.requestId}`);
    const polled = await res.json().catch(() => ({}));
    if (res.status !== 202) data = polled;
  }
  // the api login lasts 5 minutes: log in again
  if (res.status === 401) logout("Your login expired, please log in again.");
  return { status: res.status, data };
}

const ERRORS = {
  E2001: "That room does not exist.",
  E2002: "That room is full.",
  E2003: "That match has already started.",
  E2004: "You left that match.",
  E2007: "Waiting for a second player.",
  E6001: "The game is not installed on the game-server (run pnpm build:catalog).",
};
const explain = (code, fallback = "Something went wrong") => ERRORS[code] ?? `${fallback} (${code ?? "no code"})`;

// ---------- screens ----------
function show(name) {
  for (const s of ["login", "lobby", "game"]) $(`screen-${s}`).hidden = s !== name;
  $("who").textContent = session ? session.user.email : "";
}

$("devLogin").hidden = !config.devLogin;
for (const b of document.querySelectorAll("[data-dev]")) {
  b.addEventListener("click", () => doLogin("/session/dev-login", { name: b.dataset.dev }));
}
$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  doLogin("/session/login", { email: f.get("email"), password: f.get("password") });
});

async function doLogin(url, body) {
  $("loginError").textContent = "";
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    $("loginError").textContent = data.error ?? "login failed";
    return;
  }
  session = data;
  store.set("flappy.session", session);
  show("lobby");
}

function logout(message = "") {
  session = null;
  store.set("flappy.session", null);
  leaveGame();
  show("login");
  $("loginError").textContent = message;
}
$("logout").addEventListener("click", () => logout());

$("createRoom").addEventListener("click", async () => {
  $("lobbyError").textContent = "";
  const { data } = await api("POST", "/api/rooms", { gameId: config.gameId });
  if (!data.roomId) return ($("lobbyError").textContent = explain(data.code, "Could not create a room"));
  // a slow (deferred) create comes back without a ticket: ask for one
  const wsAuthUrl = data.wsAuthUrl ?? (await api("POST", `/api/rooms/${data.roomId}/ticket`)).data.wsAuthUrl;
  enterRoom(data.roomId, wsAuthUrl);
});

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("lobbyError").textContent = "";
  const code = new FormData(e.target).get("code").trim().toUpperCase();
  const { status, data } = await api("POST", `/api/rooms/${encodeURIComponent(code)}/ticket`);
  if (status !== 200) return ($("lobbyError").textContent = explain(data.code, "Could not join"));
  enterRoom(code, data.wsAuthUrl);
});

// ---------- the room and the match ----------
const renderer = new Renderer($("canvas"), config.world);

// the player's transport choice (remembered in this browser, switchable any time, even mid-match):
//   websocket - everything over the websocket
//   webrtc    - flaps and states over a WebRTC DataChannel, the rest over the websocket
//               (the game-server must allow it: packages/config/transport.json mode "webrtc")
const prefs = {
  get: () => { try { return localStorage.getItem("flappy.transport") ?? "webrtc"; } catch { return "webrtc"; } },
  set: (v) => { try { localStorage.setItem("flappy.transport", v); } catch { /* private mode */ } },
};
let transportChoice = prefs.get();
for (const b of document.querySelectorAll("#transport button")) {
  b.addEventListener("click", () => {
    transportChoice = b.dataset.mode;
    prefs.set(transportChoice);
    game?.socket.setWebrtc(transportChoice === "webrtc");
    updateBadges();
  });
}
let game = null; // { roomId, socket, room, match, seq, sentAt, ended, connection }

// STUN/TURN for the WebRTC channel, from the frontend server (TURN credentials are short-lived)
async function iceConfig() {
  try {
    const res = await fetch("/ice", { headers: { "x-session": session?.session ?? "", "x-user": session?.user.id ?? "" } });
    if (res.ok) return await res.json();
  } catch {
    // fall back to the sdk default (a public STUN server)
  }
  return null;
}

async function enterRoom(roomId, wsAuthUrl) {
  leaveGame();
  const ice = await iceConfig();
  const wsBase = wsAuthUrl.slice(0, wsAuthUrl.indexOf("/ws?"));
  game = { roomId, wsBase, room: null, match: null, seq: 0, sentAt: new Map(), ended: null, connection: "" };
  game.socket = new SocketManager({
    wsUrl: wsAuthUrl,
    onMessage: (msg, via) => onMessage(msg, via),
    onStateChange: (state) => {
      if (!game) return;
      game.connection = state === "open" ? "" : state === "reconnecting" ? "reconnecting…" : state === "disconnected" ? "connection lost" : "";
    },
    rtcOptions: {
      enabled: transportChoice === "webrtc",
      onStateChange: () => updateBadges(),
      ...(ice ? { iceServers: ice.iceServers, rtcConfig: { iceTransportPolicy: ice.iceTransportPolicy } } : {}),
    },
  });
  game.socket.connect(null);
  renderer.reset();
  $("roomCode").textContent = roomId;
  show("game");
  updateOverlay();
  updateBadges();
}

function leaveGame() {
  if (!game) return;
  game.socket.disconnect();
  game = null;
}

$("leaveRoom").addEventListener("click", async () => {
  const roomId = game?.roomId;
  leaveGame();
  if (roomId) await api("POST", `/api/rooms/${roomId}/leave`);
  show("lobby");
});
$("toLobby").addEventListener("click", () => {
  leaveGame();
  show("lobby");
});
$("copyCode").addEventListener("click", () => navigator.clipboard?.writeText(game?.roomId ?? ""));
$("startMatch").addEventListener("click", () => send("START_MATCH", {}));

function send(type, data, sequence = 0) {
  game?.socket.send({ type, sequence, timestamp: Date.now(), data });
}

function flap() {
  if (!game?.match || game.ended) return;
  const s = renderer.latest();
  if (!s || s.phase === "over" || !s.birds[s.you]?.alive) return;
  const sequence = ++game.seq;
  game.sentAt.set(sequence, performance.now());
  send("SEND_ACTION", { actionId: `flap-${sequence}`, sequence, payload: { flap: true } }, sequence);
}

function onMessage(msg, via) {
  if (!game) return;
  const { type, data } = msg;
  // the game-server routes by user: ignore events of any other room this user is in
  const room = data?.roomId ?? data?.matchId;
  if (room && room !== game.roomId) return;

  switch (type) {
    case "HANDSHAKE_COMPLETE":
      // a dropped connection comes back with the reassumption token (the ticket was single use)
      game.socket.wsUrl = `${game.wsBase}/ws?resume=${data.reassumptionToken}`;
      break;
    case "ROOM_JOINED":
    case "ROOM_PLAYER_JOINED":
      game.room = data.room;
      break;
    case "ROOM_PLAYER_LEFT":
      if (game.room) game.room = { ...game.room, players: game.room.players.filter((p) => p.playerId !== data.userId) };
      break;
    case "ROOM_CLOSED":
      game.ended = { title: "Room closed", text: data.reason === "host_left" ? "The host left the room." : "The room was closed." };
      break;
    case "ROOM_PLAYER_KICKED":
      if (data.userId === session.user.id) game.ended = { title: "Removed", text: "You were removed from the room." };
      break;
    case "MATCH_JOINED":
      game.match = data;
      game.ended = null;
      renderer.reset();
      break;
    case "MATCH_STATE_UPDATE":
      game.match ??= { matchId: data.matchId };
      renderer.push({ ...data.gameState, events: data.events });
      game.via = via;
      break;
    case "ACTION_RESULT": {
      const t = game.sentAt.get(data.sequence);
      game.sentAt.delete(data.sequence);
      if (t !== undefined) game.ping = performance.now() - t;
      break;
    }
    case "MATCH_ENDED": {
      const r = data.result ?? {};
      const me = session.user.id;
      const scores = r.scores ?? {};
      const mine = scores[me] ?? 0;
      const theirs = Object.entries(scores).find(([id]) => id !== me)?.[1] ?? 0;
      const title = r.winnerId === me ? "You win!" : r.winnerId ? "You lose" : "Draw";
      const why = { last_bird_flying: "Last bird flying.", higher_score: "Both out: higher score wins.", draw: "Both out with the same score.", forfeit: "Your rival left." }[r.reason] ?? "";
      game.ended = { title, text: `${mine} : ${theirs}. ${r.winnerId !== me && r.reason === "forfeit" ? "You left." : why}` };
      break;
    }
    case "PLAYER_CONNECTION_LOST":
      game.rivalAway = true;
      break;
    case "PLAYER_CONNECTION_RESTORED":
      game.rivalAway = false;
      break;
    case "DISCONNECTED": {
      // the sdk does not reconnect after a close the server did on purpose
      const why = {
        replaced: ["Opened elsewhere", "This account joined a game in another tab or browser, so this one was closed."],
        left: ["You left", "You left this match."],
        kicked: ["Removed", "You were removed from the room."],
        room_closed: ["Room closed", "The room was closed."],
      }[data?.reason] ?? ["Disconnected", "Could not reconnect to the game-server."];
      game.ended ??= { title: why[0], text: why[1] };
      break;
    }
    case "ERROR":
      game.error = explain(data.code);
      setTimeout(() => game && (game.error = null), 2500);
      break;
  }
  updateOverlay();
  updateBadges();
}

function updateOverlay() {
  if (!game) return;
  const me = session?.user.id;
  const players = game.room?.players ?? [];
  const isHost = game.room?.host === me;
  let title = "";
  let text = "";
  let showStart = false;
  let showLobby = false;
  if (game.ended) {
    ({ title, text } = game.ended);
    showLobby = true;
  } else if (!game.match) {
    if (!game.room) {
      title = "Connecting…";
    } else if (players.length < 2) {
      title = "Waiting for a rival";
      text = `Share the room code ${game.roomId}.`;
    } else if (isHost) {
      title = "Rival is here";
      text = "Start when you are both ready.";
      showStart = true;
    } else {
      title = "Ready";
      text = "Waiting for the host to start.";
    }
    if (game.error) text = game.error;
  }
  $("overlay").hidden = !title;
  $("overlayTitle").textContent = title;
  $("overlayText").textContent = text;
  $("startMatch").hidden = !showStart;
  $("toLobby").hidden = !showLobby;
}

function updateBadges() {
  for (const b of document.querySelectorAll("#transport button")) b.classList.toggle("active", b.dataset.mode === transportChoice);
  if (!game) return;
  // what is really in use (the choice may still be negotiating, or be refused by the server)
  const state = game.socket.rtc?.state ?? "off";
  const [label, cls, title] =
    state === "ready" ? ["on WebRTC", "rtc", "flaps and states use the DataChannel"]
    : state === "negotiating" ? ["connecting WebRTC…", "", "setting up the DataChannel"]
    : state === "waiting-retry" ? ["WebRTC retrying…", "warn", "the channel dropped, using the websocket meanwhile"]
    : transportChoice === "webrtc" && state === "disabled" ? ["server: websocket only", "warn", "set mode webrtc in packages/config/transport.json"]
    : ["on WebSocket", "", "everything uses the websocket"];
  $("netBadge").textContent = label;
  $("netBadge").className = `badge ${cls}`.trim();
  $("netBadge").title = title;
  $("pingBadge").textContent = game.ping === undefined ? "– ms" : `${Math.round(game.ping)} ms`;
}

// ---------- input ----------
addEventListener("keydown", (e) => {
  if ((e.code === "Space" || e.code === "ArrowUp") && game && !$("screen-game").hidden) {
    e.preventDefault();
    if (!e.repeat) flap();
  }
});
$("canvas").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  flap();
});

// ---------- loop ----------
function loop() {
  if (game && !$("screen-game").hidden) {
    renderer.frame({ connection: game.connection || (game.rivalAway ? "rival connection lost…" : "") });
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

show(session ? "lobby" : "login");

// read-only hooks for automated browser tests and debugging in the console
window.flappyDebug = { state: () => renderer.latest(), game: () => game && { roomId: game.roomId, rtc: game.socket.rtc?.state, via: game.via, ping: game.ping, choice: transportChoice }, flap,
  // the WebRTC path in use: local/remote candidate types of the selected pair ("relay" = through TURN)
  path: async () => {
    const pc = game?.socket.rtc?.pc;
    if (!pc) return null;
    const stats = [...(await pc.getStats()).values()];
    const pair = stats.find((s) => s.type === "candidate-pair" && s.nominated && s.state === "succeeded") ?? stats.find((s) => s.type === "candidate-pair" && s.state === "succeeded");
    const cand = (id) => stats.find((s) => s.id === id);
    const config = pc.getConfiguration();
    const locals = [...new Set(stats.filter((s) => s.type === "local-candidate").map((s) => s.candidateType))];
    return { policy: config.iceTransportPolicy, localCandidates: locals, ...(pair ? { local: cand(pair.localCandidateId)?.candidateType, remote: cand(pair.remoteCandidateId)?.candidateType, rttMs: pair.currentRoundTripTime * 1000 } : {}) };
  } };

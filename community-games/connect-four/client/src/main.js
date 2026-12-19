// Connect Four — standalone third-party browser client using @parthgoyal123/console-sdk.
import { ConsoleSDK } from "@parthgoyal123/console-sdk";
import "./style.css";

const GAME_ID = "8b5c2d1e-4f3a-4b9c-8e7d-2a1f6c9b4d0e"; // must match manifest.json
const ROWS = 6;
const COLS = 7;

const $ = (id) => document.getElementById(id);
const show = (screen) => {
  for (const name of ["boot", "lobby", "game"]) {
    $(`screen-${name}`).hidden = name !== screen;
  }
};

if (window.parent === window) {
  $("bootTitle").textContent = "Open Connect Four from the Game Portal";
  $("bootText").textContent = "Run this game inside the platform shell or local developer kit (pnpm devkit dev).";
  throw new Error("Game must run inside the platform shell iframe");
}

const sdk = new ConsoleSDK(GAME_ID);

const state = {
  me: null,
  room: null,
  match: null,
  view: null,
  pending: false,
  ended: null,
  seq: 0,
  note: "",
};

const ERRORS = {
  ROOM_NOT_FOUND: "That room does not exist.",
  ROOM_FULL: "That room is full.",
  GAME_ALREADY_STARTED: "That match has already started.",
};

function explain(err) {
  const text = String(err?.message ?? err);
  const key = Object.keys(ERRORS).find((code) => text.includes(code));
  return key ? ERRORS[key] : text;
}

function resetMatch() {
  state.match = null;
  state.view = null;
  state.pending = false;
  state.ended = null;
  state.note = "";
}

function ensureRoom(roomData, fallbackCode) {
  const roomCode = fallbackCode ?? roomData?.roomCode ?? state.room?.roomCode ?? sdk.roomCode ?? "----";
  state.room = {
    ...(state.room ?? {}),
    ...(roomData ?? {}),
    roomCode,
  };
  $("roomCode").textContent = roomCode;
  show("game");
}

function enterRoom(room, code) {
  resetMatch();
  ensureRoom(room, code);
  render();
}

async function backToLobby() {
  state.room = null;
  resetMatch();
  $("resignConfirm").hidden = true;
  show("lobby");
  await sdk.leaveRoom().catch(() => {});
}

// ---------- Platform events (wired before awaiting ready so resumed snapshots are never missed) ----------
sdk.on("ROOM_STATE_UPDATE", (d) => {
  ensureRoom(
    {
      roomId: d.roomId ?? state.room?.roomId,
      hostId: d.hostId,
      players: d.players,
    },
    d.roomCode ?? state.room?.roomCode ?? sdk.roomCode,
  );
  render();
});

sdk.on("ROOM_CLOSED", () => {
  $("resignConfirm").hidden = true;
  state.ended = { title: "Room closed", text: "The host left the room." };
  render();
});

sdk.on("ROOM_PLAYER_KICKED", (d) => {
  if (d.kickedPlayer?.userId === state.me?.userId) {
    state.ended = { title: "Removed", text: "You were removed from the room." };
  }
  render();
});

sdk.on("MATCH_JOINED", (d) => {
  ensureRoom(state.room, state.room?.roomCode ?? sdk.roomCode);
  resetMatch();
  state.match = { matchId: d.matchId };
  if (d.initialState) acceptView(d.initialState);
  render();
});

sdk.on("MATCH_STATE_UPDATE", (d) => {
  ensureRoom(state.room, state.room?.roomCode ?? sdk.roomCode);
  if (!state.match) state.match = { matchId: d.matchId ?? "resumed" };
  acceptView(d.gameState);
  render();
});

sdk.on("MATCH_ENDED", (d) => {
  ensureRoom(state.room, state.room?.roomCode ?? sdk.roomCode);
  $("resignConfirm").hidden = true;
  const r = d.result ?? {};
  const title = r.winnerId === state.me?.userId ? "You win!" : r.winnerId ? "You lose" : "Draw";
  const reasonText = {
    connect_four: "Four in a row!",
    draw: "Board is full — tie game.",
    resignation: "Resignation.",
    forfeit: "The other player left or timed out.",
    timeout: "Out of time.",
  }[r.reason] ?? "";
  state.ended = { title, text: reasonText };
  state.pending = false;
  render();
  $("toLobby").focus();
});

sdk.on("PLAYER_CONNECTION_LOST", () => {
  state.note = "Opponent connection lost…";
  render();
});

sdk.on("PLAYER_CONNECTION_RESTORED", () => {
  state.note = "";
  render();
});

sdk.on("RECONNECTING", () => {
  state.note = "Reconnecting…";
  render();
});

sdk.on("DISCONNECTED", (d) => {
  const reason = {
    replaced: "This account joined from another tab or browser.",
    kicked: "You were removed from the room.",
    left: "You left this match.",
    deleted_by_host: "The host deleted the room.",
    room_closed: "The room was closed.",
  }[d.reason];
  state.ended = { title: "Disconnected", text: reason ?? "Connection to the game server was lost." };
  state.match = null;
  state.pending = false;
  render();
});

function acceptView(view) {
  if (!view || !Array.isArray(view.board)) return;
  state.view = view;
  state.pending = false;
  state.note = "";
}

// ---------- Handshake ----------
const ready = await Promise.race([sdk.ready(), new Promise((resolve) => setTimeout(() => resolve(null), 8000))]);
if (!ready) {
  $("bootTitle").textContent = "Shell did not respond";
  $("bootText").textContent = "Reload the page inside the Game Portal or developer kit.";
  throw new Error("Timed out waiting for READY from the shell");
}

state.me = ready.player;
$("lobbyWho").textContent = state.me.displayName;
if (!state.room) {
  show("lobby");
} else {
  render();
}

// ---------- User controls ----------
$("createRoom").addEventListener("click", async () => {
  $("lobbyError").textContent = "";
  try {
    const created = await sdk.createRoom({ isPrivate: true, maxPlayers: 2 });
    const roomState = await sdk.getRoomState();
    enterRoom(roomState, created.roomCode);
  } catch (err) {
    $("lobbyError").textContent = explain(err);
  }
});

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("lobbyError").textContent = "";
  const code = String(new FormData(e.target).get("code") ?? "").trim().toUpperCase();
  if (!code) return;
  try {
    const roomState = await sdk.joinRoom(code);
    enterRoom(roomState, code);
  } catch (err) {
    $("lobbyError").textContent = explain(err);
  }
});

$("leaveRoom").addEventListener("click", backToLobby);
$("toLobby").addEventListener("click", backToLobby);
$("copyCode").addEventListener("click", () => {
  const code = state.room?.roomCode;
  if (code) navigator.clipboard?.writeText(code).catch(() => {});
});

$("startMatch").addEventListener("click", async () => {
  try {
    await sdk.startMatch();
  } catch (err) {
    state.note = explain(err);
    render();
  }
});

// Native window.confirm() is blocked inside sandboxed game iframes; use an in-game modal.
$("resign").addEventListener("click", () => {
  if (state.match && !state.ended && !state.pending) {
    $("resignConfirm").hidden = false;
    $("cancelResign").focus();
  }
});

$("cancelResign").addEventListener("click", () => {
  $("resignConfirm").hidden = true;
  $("resign").focus();
});

$("resignConfirm").addEventListener("keydown", (e) => {
  if (e.key === "Escape") $("cancelResign").click();
});

$("confirmResign").addEventListener("click", () => {
  if (!state.match || state.ended || state.pending) return;
  $("resignConfirm").hidden = true;
  send({ resign: true });
});

// ---------- Actions ----------
async function send(payload) {
  state.pending = true;
  render();
  try {
    await sdk.sendAction(`c4-${state.seq}`, payload, ++state.seq);
  } catch (err) {
    state.pending = false;
    state.note = `Move refused: ${explain(err)}`;
    render();
  }
}

function canPlayColumn(col) {
  const v = state.view;
  return Boolean(v && !state.ended && !state.pending && v.turn === v.you && v.legalColumns.includes(col));
}

function onSelectColumn(col) {
  if (!canPlayColumn(col)) return;
  send({ col });
}

// ---------- Rendering ----------
function renderPlayerCard(el, color, userId, players) {
  const v = state.view;
  const isTurn = Boolean(v && !state.ended && v.turn === color);
  const player = players.find((p) => p.userId === userId);
  const label = player?.displayName ?? (userId ? "Player" : "Waiting…");
  const isMe = Boolean(userId && userId === state.me?.userId);

  el.className = "player-card" + (isTurn ? " active" : "");
  el.replaceChildren();

  const left = document.createElement("div");
  left.className = "player-id";

  const dot = document.createElement("span");
  dot.className = `disc-dot ${color}`;

  const name = document.createElement("span");
  name.className = "player-name";
  name.textContent = isMe ? `${label} (You)` : label;

  left.append(dot, name);

  const tag = document.createElement("small");
  tag.className = "muted";
  tag.textContent = color === "r" ? "Red" : "Yellow";

  el.append(left, tag);
}

function renderBoard() {
  const v = state.view;
  const board = v?.board ?? Array(ROWS * COLS).fill(null);
  const winSet = new Set(v?.winningCells ?? []);
  const lastIdx = v?.lastMove ? v.lastMove.row * COLS + v.lastMove.col : -1;

  const headers = [];
  for (let c = 0; c < COLS; c++) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "col-btn";
    btn.dataset.col = String(c);
    btn.textContent = `↓ ${c + 1}`;
    btn.disabled = !canPlayColumn(c);
    btn.addEventListener("click", () => onSelectColumn(c));
    headers.push(btn);
  }
  $("colHeaders").replaceChildren(...headers);

  const cells = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const i = r * COLS + c;
      const val = board[i];
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cell";
      cell.dataset.row = String(r);
      cell.dataset.col = String(c);
      cell.setAttribute("aria-label", `Row ${r + 1}, Column ${c + 1}${val ? `, ${val === "r" ? "Red" : "Yellow"}` : ""}`);
      if (val) cell.classList.add(val);
      if (i === lastIdx) cell.classList.add("last");
      if (winSet.has(i)) cell.classList.add("win");
      cell.disabled = !canPlayColumn(c);
      cell.addEventListener("click", () => onSelectColumn(c));
      cells.push(cell);
    }
  }
  $("board").replaceChildren(...cells);
}

function render() {
  if (!state.room) return;
  const v = state.view;
  const players = state.room.players ?? [];
  const isHost = state.room.hostId === state.me?.userId;

  if (v) {
    renderPlayerCard($("playerR"), "r", v.players.r, players);
    renderPlayerCard($("playerY"), "y", v.players.y, players);
  } else {
    renderPlayerCard($("playerR"), "r", players[0]?.userId ?? null, players);
    renderPlayerCard($("playerY"), "y", players[1]?.userId ?? null, players);
  }

  renderBoard();

  let status = "";
  if (v && !state.ended) {
    status = v.turn === v.you ? "Your turn — pick a column." : "Waiting for opponent…";
  }
  if (state.note) status = state.note;
  $("status").textContent = status;
  $("status").className = "status" + (state.note ? " warn" : "");

  $("resign").hidden = !(state.match && !state.ended);

  let title = "";
  let text = "";
  let showStart = false;
  let showLobby = false;

  if (state.ended) {
    title = state.ended.title;
    text = state.ended.text;
    showLobby = true;
  } else if (!state.match) {
    if (players.length < 2) {
      title = "Waiting for an opponent";
      text = `Share room code ${state.room.roomCode}.`;
    } else if (isHost) {
      title = "Opponent joined";
      text = state.note || "Start the match when ready.";
      showStart = true;
    } else {
      title = "Ready";
      text = "Waiting for the host to start.";
    }
  }

  $("overlay").hidden = !title;
  $("overlayTitle").textContent = title;
  $("overlayText").textContent = text;
  $("startMatch").hidden = !showStart;
  $("toLobby").hidden = !showLobby;
}

// Optional read-only inspection helper for browser automation / DevTools
window.connectFourDebug = {
  view: () => state.view,
  state: () => ({ ...state }),
  drop: (col) => send({ col }),
};

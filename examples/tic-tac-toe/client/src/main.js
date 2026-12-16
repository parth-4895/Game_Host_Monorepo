import { PlatformFrameClient } from "./platformClient.js";

const GAME_ID = "b9c1f2e0-7c4d-4b2f-9d18-202612160001";
const $ = (id) => document.getElementById(id);

const showScreen = (name) => {
  for (const s of ["boot", "lobby", "game"]) $(`screen-${s}`).hidden = s !== name;
};

if (window.parent === window) {
  $("bootTitle").textContent = "Run via Dev-Kit";
  $("bootText").textContent = "Start with: console-game dev examples/tic-tac-toe --panes";
  throw new Error("Game client expects a parent host shell");
}

const sdk = new PlatformFrameClient(GAME_ID);
const state = {
  me: null,
  room: null,
  view: null,
  ended: null,
  seq: 0,
  pending: false,
  note: "",
};

const ready = await Promise.race([sdk.ready(), new Promise((r) => setTimeout(() => r(null), 8000))]);
if (!ready) {
  $("bootTitle").textContent = "Host handshake timed out";
  throw new Error("Missing READY event");
}
state.me = ready.player;
$("meName").textContent = state.me?.displayName ?? state.me?.userId ?? "Player";
$("transportHint").textContent = "Connected over WebSocket";
showScreen("lobby");

function render() {
  const inMatch = Boolean(state.view);
  const canStart = Boolean(
    state.room &&
      !inMatch &&
      !state.ended &&
      state.room.hostId === state.me?.userId &&
      (state.room.players?.length ?? 0) >= 2,
  );
  $("startMatch").hidden = !canStart;
  $("resignBtn").hidden = !(inMatch && !state.ended);
  $("playersText").textContent = `${state.room?.players?.length ?? 0}/2 players`;
  $("markBadge").textContent = state.view?.you ? `You: ${state.view.you}` : "Lobby";

  const board = state.view?.board ?? Array(9).fill(null);
  const winSet = new Set(state.view?.winningLine ?? []);
  document.querySelectorAll("#board .cell").forEach((btn) => {
    const idx = Number(btn.dataset.cell);
    const mark = board[idx];
    btn.textContent = mark ?? "";
    btn.className = `cell${mark ? ` mark-${mark}` : ""}${winSet.has(idx) ? " win" : ""}`;
    btn.disabled = !inMatch || Boolean(state.ended) || state.pending || !state.view?.yourTurn || mark !== null;
  });

  if (state.ended) {
    $("statusText").textContent = `${state.ended.title}${state.ended.text ? ` — ${state.ended.text}` : ""}`;
  } else if (state.note) {
    $("statusText").textContent = state.note;
  } else if (!inMatch) {
    $("statusText").textContent = canStart ? "Ready! Host can start the match." : "Waiting for 2nd player to join…";
  } else {
    $("statusText").textContent = state.view.yourTurn ? `Your turn (${state.view.you})` : "Opponent's turn…";
  }
}

function enterRoom(room, roomCode) {
  state.room = { ...room, roomCode };
  state.view = null;
  state.ended = null;
  state.seq = 0;
  state.note = "";
  $("roomCode").textContent = roomCode;
  showScreen("game");
  render();
}

$("createRoom").addEventListener("click", async () => {
  $("lobbyError").textContent = "";
  try {
    const room = await sdk.createRoom({ isPrivate: true, maxPlayers: 2 });
    const full = await sdk.getRoomState();
    enterRoom(full, room.roomCode ?? room.roomId);
  } catch (err) {
    $("lobbyError").textContent = err?.message ?? String(err);
  }
});

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("lobbyError").textContent = "";
  const code = new FormData(e.target).get("code").trim().toUpperCase();
  try {
    const joined = await sdk.joinRoom(code);
    enterRoom(joined, code);
  } catch (err) {
    $("lobbyError").textContent = err?.message ?? String(err);
  }
});

$("startMatch").addEventListener("click", async () => {
  try {
    await sdk.startMatch();
  } catch (err) {
    state.note = err?.message ?? String(err);
    render();
  }
});

$("board").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-cell]");
  if (!btn || btn.disabled) return;
  const cell = Number(btn.dataset.cell);
  state.pending = true;
  state.note = "";
  render();
  try {
    state.seq += 1;
    await sdk.sendAction("PLACE_MARK", { cell }, state.seq);
  } catch (err) {
    state.note = err?.message ?? String(err);
  } finally {
    state.pending = false;
    render();
  }
});

$("resignBtn").addEventListener("click", async () => {
  if (!state.view || state.ended || state.pending) return;
  state.pending = true;
  try {
    state.seq += 1;
    await sdk.sendAction("RESIGN", { resign: true }, state.seq);
  } catch (err) {
    state.note = err?.message ?? String(err);
  } finally {
    state.pending = false;
    render();
  }
});

$("leaveBtn").addEventListener("click", async () => {
  await sdk.leaveRoom().catch(() => {});
  state.room = null;
  state.view = null;
  state.ended = null;
  showScreen("lobby");
});

sdk.on("ROOM_STATE_UPDATE", (d) => {
  if (state.room) state.room = { ...state.room, hostId: d.hostId, players: d.players };
  render();
});

sdk.on("MATCH_JOINED", (d) => {
  state.ended = null;
  if (d.initialState) state.view = d.initialState;
  state.seq = 0;
  render();
});

sdk.on("MATCH_STATE_UPDATE", (d) => {
  state.view = d.gameState;
  render();
});

sdk.on("MATCH_ENDED", (d) => {
  const winnerId = d.result?.winnerId;
  const reason = d.result?.reason ?? "";
  const title = winnerId === state.me?.userId ? "You win!" : winnerId ? "You lose" : "Draw!";
  state.ended = { title, text: reason };
  render();
});

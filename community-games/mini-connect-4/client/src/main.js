import { ConsoleSDK } from "@console/sdk";
import "./style.css";

const GAME_ID = "3cd7b52f-a08b-441a-a160-1bcd6d1bfe66";
const $ = (id) => document.getElementById(id);
const show = (name) => {
  for (const s of ["boot", "lobby", "game"]) $(`screen-${s}`).hidden = s !== name;
};

if (window.parent === window) {
  $("bootTitle").textContent = "Open Mini Connect-4 from the Game Portal";
  $("bootText").textContent = "This game runs inside the platform shell or dev-kit (pnpm devkit dev community-games/mini-connect-4).";
  throw new Error("not in the shell");
}

const sdk = new ConsoleSDK(GAME_ID);
const game = {
  me: null,
  room: null,
  match: null,
  view: null,
  pending: false,
  ended: null,
  seq: 0,
  note: "",
};

const ready = await Promise.race([sdk.ready(), new Promise((r) => setTimeout(() => r(null), 8000))]);
if (!ready) {
  $("bootTitle").textContent = "The shell did not answer";
  $("bootText").textContent = "Reload the page in the Game Portal.";
  throw new Error("no READY from the shell");
}
game.me = ready.player;
show("lobby");

$("createRoom").addEventListener("click", async () => {
  $("lobbyError").textContent = "";
  try {
    const room = await sdk.createRoom({ isPrivate: true, maxPlayers: 2 });
    enterRoom(await sdk.getRoomState(), room.roomCode);
  } catch (err) {
    $("lobbyError").textContent = String(err?.message ?? err);
  }
});

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("lobbyError").textContent = "";
  const code = new FormData(e.target).get("code").trim().toUpperCase();
  try {
    enterRoom(await sdk.joinRoom(code), code);
  } catch (err) {
    $("lobbyError").textContent = String(err?.message ?? err);
  }
});

function resetMatch() {
  game.match = null;
  game.view = null;
  game.pending = false;
  game.ended = null;
  game.note = "";
}

function enterRoom(room, code) {
  game.room = { ...room, roomCode: code };
  resetMatch();
  $("roomCode").textContent = code;
  $("who").textContent = game.me.displayName;
  show("game");
  render();
}

async function backToLobby() {
  game.room = null;
  resetMatch();
  show("lobby");
  await sdk.leaveRoom().catch(() => {});
}

$("leaveRoom").addEventListener("click", backToLobby);
$("toLobby").addEventListener("click", backToLobby);
$("copyCode").addEventListener("click", () => navigator.clipboard?.writeText(game.room?.roomCode ?? ""));
$("startMatch").addEventListener("click", async () => {
  try {
    await sdk.startMatch();
  } catch (err) {
    game.note = String(err?.message ?? err);
    render();
  }
});

$("resign").addEventListener("click", () => {
  if (game.match && !game.ended && !game.pending) $("resignConfirm").hidden = false;
});
$("cancelResign").addEventListener("click", () => {
  $("resignConfirm").hidden = true;
});
$("confirmResign").addEventListener("click", () => {
  if (!game.match || game.ended || game.pending) return;
  $("resignConfirm").hidden = true;
  send({ resign: true });
});

sdk.on("ROOM_STATE_UPDATE", (d) => {
  if (game.room) game.room = { ...game.room, hostId: d.hostId, players: d.players };
  render();
});
sdk.on("ROOM_CLOSED", () => {
  game.ended = { title: "Room closed", text: "The host left the room." };
  render();
});
sdk.on("MATCH_JOINED", (d) => {
  resetMatch();
  game.match = { matchId: d.matchId };
  if (d.initialState?.board) game.view = d.initialState;
  render();
});
sdk.on("MATCH_STATE_UPDATE", (d) => {
  if (d.gameState?.board) game.view = d.gameState;
  game.pending = false;
  render();
});
sdk.on("MATCH_ENDED", (d) => {
  $("resignConfirm").hidden = true;
  const r = d.result ?? {};
  const title = r.winnerId === game.me.userId ? "You win!" : r.winnerId ? "You lose" : "Draw";
  game.ended = { title, text: r.reason ? `Reason: ${r.reason}` : "" };
  render();
});
sdk.on("DISCONNECTED", (d) => {
  game.ended = { title: "Disconnected", text: d.reason ?? "Connection lost." };
  game.match = null;
  render();
});

async function send(payload) {
  game.pending = true;
  game.note = "";
  render();
  try {
    await sdk.sendAction({ actionId: `mc4-${++game.seq}`, sequence: game.seq, payload });
  } catch (err) {
    game.note = String(err?.message ?? err);
  } finally {
    game.pending = false;
    render();
  }
}

function render() {
  const view = game.view;
  const cols = view?.cols ?? 5;
  const rows = view?.rows ?? 5;
  const board = view?.board ?? Array.from({ length: rows }, () => Array(cols).fill(null));
  const legal = new Set(view?.legalColumns ?? []);
  const winSet = new Set((view?.winningCells ?? []).map(([r, c]) => `${r},${c}`));

  // Triggers
  const triggersEl = $("triggers");
  triggersEl.innerHTML = "";
  for (let c = 0; c < cols; c++) {
    const btn = document.createElement("button");
    btn.className = "trigger-btn";
    btn.textContent = "↓";
    btn.disabled = !view?.yourTurn || !legal.has(c) || game.pending || Boolean(game.ended);
    btn.onclick = () => send({ column: c });
    triggersEl.appendChild(btn);
  }

  // Board
  const boardEl = $("board");
  boardEl.innerHTML = "";
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = document.createElement("div");
      cell.className = "cell";
      if (view?.yourTurn && legal.has(c) && !game.pending && !game.ended) {
        cell.onclick = () => send({ column: c });
      }
      const val = board[r][c];
      if (val) {
        const disc = document.createElement("div");
        disc.className = `token ${val === "P1" ? "p1" : "p2"}${winSet.has(`${r},${c}`) ? " win" : ""}`;
        cell.appendChild(disc);
      }
      boardEl.appendChild(cell);
    }
  }

  // Status & Overlay
  const turnDot = $("turnDot");
  const statusText = $("statusText");
  const overlay = $("overlay");
  const startBtn = $("startMatch");
  const toLobbyBtn = $("toLobby");

  $("resign").hidden = !game.match || Boolean(game.ended);

  if (game.ended) {
    overlay.hidden = false;
    $("overlayTitle").textContent = game.ended.title;
    $("overlayText").textContent = game.ended.text;
    startBtn.hidden = true;
    toLobbyBtn.hidden = false;
    turnDot.className = "dot";
    statusText.textContent = game.ended.title;
  } else if (!game.match) {
    overlay.hidden = false;
    const count = game.room?.players?.length ?? 1;
    const isHost = game.room?.hostId === game.me?.userId;
    $("overlayTitle").textContent = count < 2 ? "Waiting for opponent" : "Ready to start";
    $("overlayText").textContent = count < 2 ? `Share room code ${game.room?.roomCode ?? ""}` : "Both players joined.";
    startBtn.hidden = !(isHost && count >= 2);
    toLobbyBtn.hidden = true;
    turnDot.className = "dot";
    statusText.textContent = "Waiting in room…";
  } else {
    overlay.hidden = true;
    turnDot.className = `dot ${view?.currentPlayer === "P1" ? "p1" : "p2"}`;
    statusText.textContent = game.note || (view?.yourTurn ? "Your turn — drop a disc" : "Opponent's turn…");
  }
}

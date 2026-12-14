// Flappy Duel: the game client. It runs in the platform shell's iframe and talks ONLY to
// ConsoleSDK (postMessage to the shell). The shell does the login, the rooms and the connection
// to the game-server (websocket, plus WebRTC if the player picks it in the shell's switch).
//
//   this page ──ConsoleSDK──▶ shell (apps/shell host) ──▶ api + game-server ──▶ worker: backend/
//
// It never decides anything: it sends flaps (SEND_ACTION) and draws the states it gets.
import { ConsoleSDK } from "@parthgoyal123/console-sdk";
import { WORLD } from "../../backend/1.0.0/server/world.js";
import { Renderer } from "./render.js";
import "./style.css";

const GAME_ID = "359e912b-0dbd-4481-8a4e-bbd18df20b78"; // backend/1.0.0/manifest.json
const $ = (id) => document.getElementById(id);

function show(name) {
  for (const s of ["boot", "lobby", "game"]) $(`screen-${s}`).hidden = s !== name;
}

// ---------- start: only inside the shell ----------
if (window.parent === window) {
  $("bootTitle").textContent = "Open Flappy Duel from the Game Portal";
  $("bootText").textContent = "This game runs inside the platform shell (apps/shell: pnpm shell, then http://localhost:5180/host.html).";
  throw new Error("not in the shell"); // stop here
}

const sdk = new ConsoleSDK(GAME_ID);
const renderer = new Renderer($("canvas"), WORLD);
const game = {
  me: null, // the platform's player profile
  room: null, // { roomId, roomCode, hostId, players }
  match: null, // { matchId }
  ended: null, // { title, text }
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

// ---------- lobby ----------
const ERRORS = {
  ROOM_NOT_FOUND: "That room does not exist.",
  ROOM_FULL: "That room is full.",
  GAME_ALREADY_STARTED: "That match has already started.",
};
const explain = (err) => {
  const text = String(err?.message ?? err);
  const code = Object.keys(ERRORS).find((c) => text.includes(c));
  return code ? ERRORS[code] : text;
};

$("createRoom").addEventListener("click", async () => {
  $("lobbyError").textContent = "";
  try {
    const room = await sdk.createRoom({ isPrivate: true, maxPlayers: 2 });
    enterRoom(await sdk.getRoomState(), room.roomCode);
  } catch (err) {
    $("lobbyError").textContent = explain(err);
  }
});

$("joinForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("lobbyError").textContent = "";
  const code = new FormData(e.target).get("code").trim().toUpperCase();
  try {
    enterRoom(await sdk.joinRoom(code), code);
  } catch (err) {
    $("lobbyError").textContent = explain(err);
  }
});

function enterRoom(room, code) {
  game.room = { ...room, roomCode: code };
  game.match = null;
  game.ended = null;
  renderer.reset();
  $("roomCode").textContent = code;
  $("who").textContent = game.me.displayName;
  show("game");
  update();
}

async function backToLobby() {
  game.room = null;
  game.match = null;
  game.ended = null;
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
    game.note = explain(err);
    update();
  }
});

// ---------- events from the platform ----------
sdk.on("ROOM_STATE_UPDATE", (d) => {
  if (game.room) game.room = { ...game.room, hostId: d.hostId, players: d.players };
  update();
});
sdk.on("ROOM_CLOSED", () => {
  game.ended = { title: "Room closed", text: "The host left the room." };
  update();
});
sdk.on("ROOM_PLAYER_KICKED", (d) => {
  if (d.kickedPlayer.userId === game.me.userId) game.ended = { title: "Removed", text: "You were removed from the room." };
  update();
});
sdk.on("MATCH_JOINED", (d) => {
  game.match = { matchId: d.matchId };
  game.ended = null;
  game.note = "";
  renderer.reset();
  if (d.initialState) renderer.push(d.initialState);
  update();
});
sdk.on("MATCH_STATE_UPDATE", (d) => {
  renderer.push(d.gameState);
});
sdk.on("MATCH_ENDED", (d) => {
  const r = d.result ?? {};
  const scores = r.scores ?? {};
  const mine = scores[game.me.userId] ?? 0;
  const theirs = Object.entries(scores).find(([id]) => id !== game.me.userId)?.[1] ?? 0;
  const title = r.winnerId === game.me.userId ? "You win!" : r.winnerId ? "You lose" : "Draw";
  const why = { last_bird_flying: "Last bird flying.", higher_score: "Both out: higher score wins.", draw: "Both out with the same score.", forfeit: "Someone left." }[r.reason] ?? "";
  game.ended = { title, text: `${mine} : ${theirs}. ${why}` };
  game.match = null;
  update();
});
sdk.on("PLAYER_CONNECTION_LOST", () => (game.note = "rival connection lost…"));
sdk.on("PLAYER_CONNECTION_RESTORED", () => (game.note = ""));
sdk.on("RECONNECTING", () => (game.note = "reconnecting…"));
sdk.on("DISCONNECTED", (d) => {
  const why = { replaced: "This account joined a game in another tab or browser.", kicked: "You were removed from the room.", left: "You left this match.", deleted_by_host: "The host deleted the room.", room_closed: "The room was closed." }[d.reason];
  game.ended = { title: "Disconnected", text: why ?? "The connection to the game-server was lost." };
  game.match = null;
  update();
});

// ---------- overlay ----------
function update() {
  if (!game.room) return;
  const players = game.room.players ?? [];
  const isHost = game.room.hostId === game.me.userId;
  let title = "";
  let text = "";
  let start = false;
  let lobby = false;
  if (game.ended) {
    ({ title, text } = game.ended);
    lobby = true;
  } else if (!game.match) {
    if (players.length < 2) {
      title = "Waiting for a rival";
      text = `Share the room code ${game.room.roomCode}.`;
    } else if (isHost) {
      title = "Rival is here";
      text = game.note || "Start when you are both ready.";
      start = true;
    } else {
      title = "Ready";
      text = "Waiting for the host to start.";
    }
  }
  $("overlay").hidden = !title;
  $("overlayTitle").textContent = title;
  $("overlayText").textContent = text;
  $("startMatch").hidden = !start;
  $("toLobby").hidden = !lobby;
}

// ---------- input: a flap is a SEND_ACTION ----------
function flap() {
  if (!game.match || game.ended) return;
  const s = renderer.latest();
  if (!s || s.phase === "over" || !s.birds[s.you]?.alive) return;
  const sequence = ++game.seq;
  sdk.sendAction("flap", { flap: true }, sequence).catch(() => {}); // a refused flap changes nothing
}
addEventListener("keydown", (e) => {
  if ((e.code === "Space" || e.code === "ArrowUp") && !$("screen-game").hidden) {
    e.preventDefault();
    if (!e.repeat) flap();
  }
});
$("canvas").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  flap();
});

// ---------- draw ----------
function loop() {
  if (!$("screen-game").hidden) renderer.frame({ connection: game.note });
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// read-only hooks for automated browser tests
window.flappyDebug = { state: () => renderer.latest(), game: () => ({ ...game }), flap };

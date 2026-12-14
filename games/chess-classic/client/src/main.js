// Chess: the game client. It runs in the platform shell's iframe and talks ONLY to ConsoleSDK
// (postMessage to the shell). The shell does the login, the rooms and the connection to the
// game-server (websocket, plus WebRTC if the player picks it in the shell's switch).
//
//   this page ──ConsoleSDK──▶ shell (apps/shell host) ──▶ api + game-server ──▶ worker: backend/
//
// It never decides anything: a move is a SEND_ACTION { from, to }, and it draws the state it gets back,
// including the legal moves the server computed for this player.
import { ConsoleSDK } from "@parthgoyal123/console-sdk";
import "./style.css";

const GAME_ID = "39c5c0ad-5c98-4626-9270-4fb44c0eec33"; // backend/1.0.0/manifest.json
const $ = (id) => document.getElementById(id);
const show = (name) => { for (const s of ["boot", "lobby", "game"]) $(`screen-${s}`).hidden = s !== name; };

// ---------- start: only inside the shell ----------
if (window.parent === window) {
  $("bootTitle").textContent = "Open Chess from the Game Portal";
  $("bootText").textContent = "This game runs inside the platform shell (apps/shell: pnpm shell, then http://localhost:5180/host.html).";
  throw new Error("not in the shell");
}

const sdk = new ConsoleSDK(GAME_ID);
const game = {
  me: null, // the platform's player profile
  room: null, // { roomId, roomCode, hostId, players }
  match: null, // { matchId }
  view: null, // the latest state from the server (this player's view)
  moves: [], // [san] of the whole game, built from the updates
  selected: null, // square name
  pending: false, // a move is on its way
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
const ERRORS = { ROOM_NOT_FOUND: "That room does not exist.", ROOM_FULL: "That room is full.", GAME_ALREADY_STARTED: "That match has already started." };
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

function resetMatch() {
  game.match = null; game.view = null; game.moves = []; game.selected = null; game.pending = false; game.ended = null; game.note = "";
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
  try { await sdk.startMatch(); } catch (err) { game.note = explain(err); render(); }
});
// Native confirm() is blocked in the hosted game's sandboxed iframe; use an in-game dialog.
$("resign").addEventListener("click", () => {
  if (game.match && !game.ended && !game.pending) {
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
  if (!game.match || game.ended || game.pending) return;
  $("resignConfirm").hidden = true;
  send({ resign: true });
});

// ---------- events from the platform ----------
sdk.on("ROOM_STATE_UPDATE", (d) => {
  if (game.room) game.room = { ...game.room, hostId: d.hostId, players: d.players };
  render();
});
sdk.on("ROOM_CLOSED", () => { game.ended = { title: "Room closed", text: "The host left the room." }; render(); });
sdk.on("ROOM_PLAYER_KICKED", (d) => {
  if (d.kickedPlayer.userId === game.me.userId) game.ended = { title: "Removed", text: "You were removed from the room." };
  render();
});
sdk.on("MATCH_JOINED", (d) => {
  resetMatch();
  game.match = { matchId: d.matchId };
  accept(d.initialState);
  render();
});
sdk.on("MATCH_STATE_UPDATE", (d) => { accept(d.gameState); render(); });
sdk.on("MATCH_ENDED", (d) => {
  $("resignConfirm").hidden = true;
  const r = d.result ?? {};
  const title = r.winnerId === game.me.userId ? "You win!" : r.winnerId ? "You lose" : "Draw";
  const why = {
    checkmate: "Checkmate.", resignation: "Resignation.", forfeit: "The other player left.", stalemate: "Stalemate.",
    insufficient_material: "Not enough material to mate.", fifty_move_rule: "Fifty moves without a capture or pawn move.",
    threefold_repetition: "The same position three times.", timeout: "Out of time.",
  }[r.reason] ?? "";
  game.ended = { title, text: why };
  game.selected = null;
  render();
  $("toLobby").focus();
});
sdk.on("PLAYER_CONNECTION_LOST", () => { game.note = "opponent connection lost…"; render(); });
sdk.on("PLAYER_CONNECTION_RESTORED", () => { game.note = ""; render(); });
sdk.on("RECONNECTING", () => { game.note = "reconnecting…"; render(); });
sdk.on("DISCONNECTED", (d) => {
  const why = { replaced: "This account joined a game in another tab or browser.", kicked: "You were removed from the room.", left: "You left this match.", deleted_by_host: "The host deleted the room.", room_closed: "The room was closed." }[d.reason];
  game.ended = { title: "Disconnected", text: why ?? "The connection to the game-server was lost." };
  game.match = null;
  render();
});

// the server sends the last 12 moves with every update; the full list is built from them
function accept(view) {
  if (!view?.board) return;
  const before = game.view?.moveCount ?? 0;
  const missing = view.moveCount - game.moves.length;
  if (missing > 0) game.moves.push(...view.recent.slice(-missing).map((m) => m.san));
  if (view.moveCount < before) game.moves = view.recent.map((m) => m.san); // a fresh game
  game.view = view;
  game.selected = null;
  game.pending = false;
  game.note = "";
}

// ---------- moves ----------
async function send(payload) {
  game.pending = true;
  try {
    await sdk.sendAction(`m${game.seq}`, payload, ++game.seq);
  } catch (err) {
    game.pending = false;
    game.note = `That move was refused: ${String(err?.message ?? err)}`;
    game.selected = null;
  }
  render();
}

function onSquare(name) {
  const v = game.view;
  if (!v || game.ended || game.pending || v.turn !== v.you) return;
  const legal = v.legal[game.selected] ?? [];
  if (game.selected && legal.includes(name)) return tryMove(game.selected, name);
  game.selected = v.legal[name] && name !== game.selected ? name : null;
  render();
}

function tryMove(from, to) {
  const v = game.view;
  const piece = v.board[idx(from)];
  const lastRank = v.you === "w" ? "8" : "1";
  if (piece.toLowerCase() === "p" && to[1] === lastRank) return askPromotion((promotion) => send({ from, to, promotion }));
  send({ from, to });
}

function askPromotion(done) {
  const box = $("promoChoices");
  box.replaceChildren();
  for (const p of ["q", "r", "b", "n"]) {
    const b = document.createElement("button");
    b.textContent = GLYPH[game.view.you === "w" ? p.toUpperCase() : p];
    b.addEventListener("click", () => { $("promo").hidden = true; done(p); });
    box.append(b);
  }
  $("promo").hidden = false;
}

// ---------- drawing ----------
const GLYPH = { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙", k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const FILES = "abcdefgh";
const idx = (name) => FILES.indexOf(name[0]) + (Number(name[1]) - 1) * 8;
const nameOf = (i) => FILES[i % 8] + (Math.floor(i / 8) + 1);

function drawBoard() {
  const v = game.view;
  const flip = v?.you === "b"; // black sees the board from their side
  const cells = [];
  const last = v?.recent.at(-1);
  const targets = new Set(v?.legal[game.selected] ?? []);
  const kingSq = v?.check ? v.board.indexOf(v.turn === "w" ? "K" : "k") : -1;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const i = flip ? row * 8 + (7 - col) : (7 - row) * 8 + col;
      const name = nameOf(i);
      const ch = v?.board[i] ?? ".";
      const cell = document.createElement("div");
      cell.className = "sq " + ((i % 8 + Math.floor(i / 8)) % 2 === 0 ? "d" : "l");
      cell.dataset.sq = name;
      if (last && (name === last.from || name === last.to)) cell.classList.add("last");
      if (name === game.selected) cell.classList.add("sel");
      if (i === kingSq) cell.classList.add("check");
      if (targets.has(name)) cell.classList.add("target", ...(ch !== "." ? ["occ"] : []));
      if (ch !== ".") {
        const p = document.createElement("span");
        p.className = "piece " + (ch === ch.toUpperCase() ? "w" : "b");
        p.textContent = GLYPH[ch];
        cell.append(p);
      }
      if (col === 0) { const c = document.createElement("span"); c.className = "coord r"; c.textContent = name[1]; cell.append(c); }
      if (row === 7) { const c = document.createElement("span"); c.className = "coord f"; c.textContent = name[0]; cell.append(c); }
      cell.addEventListener("click", () => onSquare(name));
      cells.push(cell);
    }
  }
  $("board").replaceChildren(...cells);
}

function render() {
  if (!game.room) return;
  const v = game.view;
  const players = game.room.players ?? [];
  const isHost = game.room.hostId === game.me.userId;
  const nameOfPlayer = (id) => players.find((p) => p.userId === id)?.displayName ?? "Opponent";

  drawBoard();

  // player strips: the opponent on top, me at the bottom
  const strip = (el, colour, id) => {
    el.className = "player" + (v && v.turn === colour && !game.ended ? " turn" : "");
    el.replaceChildren();
    const dot = document.createElement("span"); dot.className = `dot ${colour ?? ""}`;
    const label = document.createElement("span"); label.append(dot, id ? nameOfPlayer(id) : "Waiting…");
    const small = document.createElement("small"); small.textContent = colour ? (colour === "w" ? "White" : "Black") : "";
    el.append(label, small);
  };
  if (v) {
    const foeColour = v.you === "w" ? "b" : "w";
    strip($("foe"), foeColour, v.players[foeColour]);
    strip($("me"), v.you, v.players[v.you]);
  } else {
    const foe = players.find((p) => p.userId !== game.me.userId);
    strip($("foe"), null, foe?.userId);
    strip($("me"), null, game.me.userId);
  }

  // status line
  let status = "";
  if (v && !game.ended) status = v.turn === v.you ? (v.check ? "Check! Your move." : "Your move.") : (v.check ? "Check. Waiting for your opponent…" : "Waiting for your opponent…");
  if (game.note) status = game.note;
  $("status").textContent = status;
  $("status").className = "status" + (game.note ? " warn" : "");

  // move list
  const items = [];
  for (let i = 0; i < game.moves.length; i += 2) {
    const li = document.createElement("li");
    const n = document.createElement("span"); n.textContent = `${i / 2 + 1}. `;
    li.append(n, [game.moves[i], game.moves[i + 1]].filter(Boolean).join(" "));
    items.push(li);
  }
  $("moves").replaceChildren(...items);
  $("moves").scrollTop = $("moves").scrollHeight;
  $("resign").hidden = !(game.match && !game.ended);

  // overlay: before the match and after it
  let title = "", text = "", start = false, lobby = false;
  if (game.ended) {
    ({ title, text } = game.ended);
    lobby = true;
  } else if (!game.match) {
    if (players.length < 2) { title = "Waiting for an opponent"; text = `Share the room code ${game.room.roomCode}.`; }
    else if (isHost) { title = "Opponent is here"; text = game.note || "Start when you are both ready."; start = true; }
    else { title = "Ready"; text = "Waiting for the host to start."; }
  }
  $("overlay").hidden = !title;
  $("overlayTitle").textContent = title;
  $("overlayText").textContent = text;
  $("startMatch").hidden = !start;
  $("toLobby").hidden = !lobby;
}

// read-only hooks for automated browser tests
window.chessDebug = {
  view: () => game.view,
  game: () => ({ ...game }),
  move: (from, to, promotion) => send(promotion ? { from, to, promotion } : { from, to }),
};

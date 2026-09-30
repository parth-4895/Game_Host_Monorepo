// two (or more) game clients on one page, each one its own SocketManager (+ RtcTransport)
// from the shell sdk, served by the demo server from apps/shell/src/socket/
//   ?clients=1&name=bob   one client per tab / device instead of two on one page
import { SocketManager } from "/sdk/socketManager.js";

const params = new URLSearchParams(location.search);
const clientCount = Math.min(Math.max(Number(params.get("clients")) || 2, 1), 4);
const defaultNames = params.get("name") ? [params.get("name")] : ["alice", "bob", "carol", "dave"];

const $ = (sel, el = document) => el.querySelector(sel);
const roomInput = $("#room");
roomInput.value = params.get("room") ?? roomInput.value;

// ---------- server controls ----------
const api = (path, body) =>
  fetch(path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}).then((r) => r.json());

for (const button of document.querySelectorAll("#mode button")) {
  button.addEventListener("click", () => api("/api/mode", { mode: button.dataset.mode }).then(refreshServer));
}
const loss = $("#loss");
loss.addEventListener("input", () => {
  $("#lossValue").textContent = `${loss.value}%`;
  api("/api/loss", { loss: Number(loss.value) / 100 });
});

let serverState = null;
async function refreshServer() {
  try {
    serverState = await api("/api/state");
  } catch {
    $("#serverStats").textContent = "server: not reachable";
    return;
  }
  const t = serverState.transport;
  for (const button of document.querySelectorAll("#mode button")) {
    button.classList.toggle("active", button.dataset.mode === t.mode);
  }
  if (document.activeElement !== loss) {
    loss.value = Math.round(serverState.loss * 100);
    $("#lossValue").textContent = `${loss.value}%`;
  }
  $("#serverStats").textContent =
    `server: mode=${t.mode} · open channels=${t.openChannels} · offers=${t.offers} opened=${t.opened} fallbacks=${t.fallbacks}` +
    ` · fastOut=${t.fastOut} fastIn=${t.fastIn} fallbackOut=${t.fallbackOut} tailOut=${t.tailOut}` +
    (serverState.loss > 0 ? ` · simulated loss: ${serverState.droppedOut} out / ${serverState.droppedIn} in dropped` : "");
  for (const client of clients) client.refreshKill();
}
setInterval(refreshServer, 1000);
refreshServer();

// ---------- a client ----------
class DemoClient {
  constructor(name) {
    this.el = $("#clientTemplate").content.firstElementChild.cloneNode(true);
    $("#clients").append(this.el);
    this.nameInput = $(".name", this.el);
    this.nameInput.value = name;
    this.useRtc = $(".useRtc", this.el);
    this.board = [...this.el.querySelectorAll(".board button")];

    this.socket = null;
    this.actionSeq = 0;
    this.sentAt = new Map(); // actionId -> performance.now()
    this.room = null;
    this.match = null; // { playerIds } while a match runs
    this.game = null; // last gameState
    this.lastViaState = null;
    this.counts = { stateRtc: 0, stateWs: 0, actRtc: 0, actWs: 0 };

    $(".connect", this.el).addEventListener("click", () => (this.socket ? this.disconnect() : this.connect()));
    $(".start", this.el).addEventListener("click", () => this.command("START_MATCH", {}));
    $(".leave", this.el).addEventListener("click", () => this.command("LEAVE_MATCH", {}));
    $(".kill", this.el).addEventListener("click", () =>
      api("/api/kill-channel", { user: this.name }).then((r) => this.log("sdk", r.error ? `kill: ${r.error}` : "channel killed on the server")),
    );
    this.board.forEach((cell) => cell.addEventListener("click", () => this.move(Number(cell.dataset.cell))));
    this.render();
  }

  get name() {
    return this.nameInput.value.trim();
  }

  connect() {
    const room = roomInput.value.trim().toUpperCase();
    if (!/^[A-Za-z0-9_-]{1,24}$/.test(this.name) || !room) {
      this.log("sdk", "name / room: letters, digits, - and _ only", true);
      return;
    }
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const wsUrl = `${scheme}://${location.host}/ws?user=${encodeURIComponent(this.name)}&room=${encodeURIComponent(room)}`;

    this.socket = new SocketManager({
      wsUrl,
      onMessage: (message, via) => this.onMessage(message, via),
      onStateChange: (state) => this.setBadge(".ws", "WS", state),
      webrtc: this.useRtc.checked,
      rtcOptions: { onStateChange: (state) => this.setBadge(".rtc", "RTC", state) },
    });
    this.setBadge(".rtc", "RTC", this.socket.rtc?.state ?? "not offered");
    this.socket.connect(null);
    this.nameInput.disabled = true;
    this.useRtc.disabled = true;
    $(".connect", this.el).textContent = "Disconnect";
    $(".connect", this.el).classList.remove("primary");
    this.log("sdk", `connecting to ${room} (${this.useRtc.checked ? "will offer WebRTC" : "WebSocket only"})`);
  }

  disconnect() {
    this.socket.disconnect();
    this.socket = null;
    this.room = null;
    this.match = null;
    this.game = null;
    this.nameInput.disabled = false;
    this.useRtc.disabled = false;
    $(".connect", this.el).textContent = "Connect";
    $(".connect", this.el).classList.add("primary");
    this.setBadge(".rtc", "RTC", "off");
    this.log("sdk", "disconnected");
    this.render();
  }

  command(type, data) {
    this.socket?.send({ type, sequence: 0, timestamp: Date.now(), data });
    this.log("sdk", `→ ${type}`);
  }

  move(cell) {
    if (!this.socket) return;
    const sequence = ++this.actionSeq;
    const actionId = `${this.name}-${sequence}`;
    const via = this.socket.rtc?.isReady() ? "rtc" : "ws";
    this.counts[via === "rtc" ? "actRtc" : "actWs"]++;
    this.sentAt.set(actionId, performance.now());
    this.socket.send({ type: "SEND_ACTION", sequence, timestamp: Date.now(), data: { actionId, sequence, payload: { cell } } });
    this.log(via, `→ SEND_ACTION cell ${cell} (#${sequence})`);
    this.render();
  }

  onMessage(message, via = "sdk") {
    const { type, data } = message;
    switch (type) {
      case "ROOM_JOINED":
      case "ROOM_PLAYER_JOINED":
      case "ROOM_PLAYER_LEFT":
        this.room = data.room;
        this.log(via, `${type} ${data.playerId ?? ""} · players: ${data.room.players.map((p) => p.playerId).join(", ")}`);
        break;
      case "MATCH_JOINED":
        this.match = { playerIds: data.playerIds };
        this.endText = null;
        this.room = this.room && { ...this.room, phase: "PLAYING" };
        this.log(via, `MATCH_JOINED ${data.playerIds.join(" vs ")}`);
        break;
      case "MATCH_STATE_UPDATE": {
        this.game = data.gameState;
        this.lastViaState = via;
        this.match ??= { playerIds: Object.values(data.gameState.players ?? {}) };
        this.room = this.room && { ...this.room, phase: "PLAYING" };
        this.counts[via === "rtc" ? "stateRtc" : "stateWs"]++;
        const placed = data.events?.find((e) => e.type === "MARK_PLACED");
        this.flashCell = placed ? placed.data.cell : null;
        this.log(via, `MATCH_STATE_UPDATE v${data.sequence}${data.snapshot ? " (snapshot)" : ""}${placed ? ` · ${placed.data.mark} → ${placed.data.cell}` : ""}`);
        break;
      }
      case "ACTION_RESULT": {
        const started = this.sentAt.get(data.actionId);
        this.sentAt.delete(data.actionId);
        if (started !== undefined) this.lastRtt = performance.now() - started;
        this.log(via, `ACTION_RESULT #${data.sequence} ${data.accepted ? "accepted" : `refused ${data.errorCode}${data.reason ? ` (${data.reason})` : ""}`}`, !data.accepted);
        break;
      }
      case "MATCH_ENDED": {
        const winner = data.result?.winnerId;
        this.endText = winner ? `${winner === this.name ? "You win" : `${winner} wins`} (${data.result.reason})` : "Draw";
        this.match = null;
        this.room = this.room && { ...this.room, phase: "waiting" };
        this.log(via, `MATCH_ENDED · ${this.endText}`);
        break;
      }
      case "ERROR":
        this.log(via, `ERROR ${data.code}`, true);
        break;
      case "RECONNECTING":
        this.log("sdk", `reconnecting (attempt ${data.attempt}/${data.maxAttempts})`, true);
        break;
      case "DISCONNECTED":
        this.log("sdk", "gave up reconnecting", true);
        break;
      default:
        this.log(via, type);
    }
    this.render();
  }

  render() {
    const connected = Boolean(this.socket && this.room);
    const playing = Boolean(this.match && this.game);
    const isHost = this.room?.host === this.name;
    $(".start", this.el).disabled = !connected || !isHost || playing || (this.room?.players.length ?? 0) < 2;
    $(".leave", this.el).disabled = !playing;
    $(".role", this.el).textContent = connected ? `${isHost ? "host" : "guest"} · ${this.room.roomId}` : "";

    const board = this.game?.board ?? Array(9).fill(null);
    const myTurn = playing && this.game.turn === this.name && !this.game.forfeitedBy;
    this.board.forEach((cell, i) => {
      cell.textContent = board[i] ?? "";
      cell.className = board[i] ?? "";
      if (i === this.flashCell && this.lastViaState) cell.classList.add(`flash-${this.lastViaState === "rtc" ? "rtc" : "ws"}`);
      cell.disabled = !myTurn || board[i] !== null;
    });

    let status;
    if (!this.socket) status = "Not connected";
    else if (!this.room) status = "Connecting…";
    else if (playing) {
      const mark = this.game.players?.X === this.name ? "X" : "O";
      status = myTurn ? `<b>Your turn</b> (you are ${mark})` : `Waiting for ${this.game.turn} (you are ${mark})`;
      if (this.lastViaState) status += `<br>last update via <b>${this.lastViaState.toUpperCase()}</b>`;
    } else if (this.endText) status = `<b>${this.endText}</b><br>${isHost ? "Start again when ready" : "Waiting for the host"}`;
    else if (this.room.players.length < 2) status = "Waiting for a second player…";
    else status = isHost ? "Press <b>Start match</b>" : "Waiting for the host to start";
    $(".status", this.el).innerHTML = status;

    $(".s-state-rtc", this.el).textContent = this.counts.stateRtc;
    $(".s-state-ws", this.el).textContent = this.counts.stateWs;
    $(".s-act-rtc", this.el).textContent = this.counts.actRtc;
    $(".s-act-ws", this.el).textContent = this.counts.actWs;
    $(".s-rtt", this.el).textContent = this.lastRtt === undefined ? "–" : `${this.lastRtt.toFixed(1)} ms`;
    const rtcStats = this.socket?.rtc?.stats;
    $(".s-resend", this.el).textContent = rtcStats ? `${rtcStats.resends} / ${rtcStats.staleDropped}` : "– / –";
    this.refreshKill();
  }

  refreshKill() {
    $(".kill", this.el).disabled = !serverState?.channels?.[this.name] || !this.socket;
  }

  setBadge(selector, label, state) {
    const badge = $(selector, this.el);
    badge.dataset.state = state;
    badge.textContent = `${label}: ${state}`;
    if (selector === ".rtc" && this.socket) this.log("sdk", `rtc ${state}`);
    this.render?.();
  }

  log(via, text, isError = false) {
    const list = $(".log", this.el);
    const li = document.createElement("li");
    const time = new Date().toLocaleTimeString([], { hour12: false });
    li.innerHTML = `<span class="t">${time}</span> <span class="via ${via}">${via.toUpperCase()}</span> `;
    const body = document.createElement("span");
    body.textContent = text;
    if (isError) body.className = "err";
    li.append(body);
    list.append(li);
    while (list.children.length > 200) list.firstElementChild.remove();
    list.scrollTop = list.scrollHeight;
  }
}

const clients = [];
for (let i = 0; i < clientCount; i++) clients.push(new DemoClient(defaultNames[i] ?? `player${i + 1}`));

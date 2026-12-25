import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

function toSlug(raw) {
  return String(raw || "my-game")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "my-game";
}

function toDisplayName(raw, slug) {
  if (raw && String(raw).trim()) return String(raw).trim();
  return slug
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

/**
 * Scaffold a runnable external game folder (`manifest.json`, `server/index.js`,
 * `client/` + `dist/index.html`, and optional custom `api-server.mjs`).
 */
export async function initGame({
  dir = ".",
  name = null,
  template = "dual",
  withApi = false,
  force = false,
} = {}) {
  if (!["dual", "ws", "iframe"].includes(template)) {
    throw new Error(`Invalid template "${template}". Expected dual, ws, or iframe.`);
  }

  const targetDir = path.resolve(dir);
  const folderName = path.basename(targetDir);
  const slug = toSlug(name ?? folderName);
  const displayName = toDisplayName(name, slug);
  const gameId = crypto.randomUUID();

  const manifestPath = path.join(targetDir, "manifest.json");
  const exists = await fs.access(manifestPath).then(() => true, () => false);
  if (exists && !force) {
    throw new Error(`manifest.json already exists in ${targetDir} (pass --force to overwrite)`);
  }

  await fs.mkdir(path.join(targetDir, "server"), { recursive: true });
  await fs.mkdir(path.join(targetDir, "client/src"), { recursive: true });
  await fs.mkdir(path.join(targetDir, "dist"), { recursive: true });

  const includeApi = withApi || template === "ws";

  const pkg = {
    name: slug,
    version: "1.0.0",
    private: true,
    type: "module",
    scripts: {
      dev: "console-game dev .",
      "dev:panes": "console-game dev . --panes",
      server: "console-game start server . --port 4310",
      validate: "console-game validate . --runtime",
      simulate: "console-game simulate . --games 3",
      build: "vite build",
      ...(includeApi ? { api: "node api-server.mjs" } : {}),
    },
    dependencies: {
      "@game-portal/dev-kit": "^1.0.0",
      zod: "^4.4.3",
      ...(includeApi ? { express: "^4.21.2" } : {}),
    },
    devDependencies: {
      vite: "^8.0.12",
    },
  };

  const manifest = {
    manifestVersion: 1,
    gameId,
    publicName: `local/${slug}`,
    displayName,
    version: "1.0.0",
    sdkVersion: "^1.0.0",
    executionModel: "sync_state",
    playerConfig: { minPlayers: 2, maxPlayers: 2 },
    leaderboardTypes: ["wins"],
    turnConfig: {
      turnTimeoutSeconds: 30,
      turnTimeoutAction: "skip",
      timerVisible: true,
    },
    capabilities: { rendersOwnLobby: false, handlesDisconnectUI: false },
    sandboxPermissions: { allowForms: false, allowPopups: false, allowSameOrigin: true },
  };

  const serverCode = `import { z } from "zod";
import { GamePluginContract } from "game-plugin-sdk/GamePluginContract.js";
import { InvalidActionError } from "game-plugin-sdk/PluginErrors.js";

export const actionSchema = z.object({
  pick: z.number().int().min(1).max(10),
});

export default class StarterDuel extends GamePluginContract {
  getExecutionModel() {
    return "sync_state";
  }

  getInitialState(playerIds) {
    return {
      players: [...playerIds],
      turn: playerIds[0],
      picks: {},
      winnerId: null,
    };
  }

  getCurrentTurn(state) {
    return state.winnerId || Object.keys(state.picks).length >= 2 ? null : state.turn;
  }

  getPlayerView(state, playerId) {
    const done = Object.keys(state.picks).length >= 2 || Boolean(state.winnerId);
    return {
      you: playerId,
      myPick: state.picks[playerId] ?? null,
      movesPlayed: Object.keys(state.picks).length,
      yourTurn: !done && state.turn === playerId,
      winnerId: state.winnerId,
      picks: done ? { ...state.picks } : null,
    };
  }

  applyAction(state, action, playerId) {
    if (!state.players.includes(playerId)) throw new InvalidActionError("Not a player", action.actionId);
    if (state.turn !== playerId) throw new InvalidActionError("Not your turn", action.actionId);
    if (state.picks[playerId] !== undefined) throw new InvalidActionError("Already picked", action.actionId);

    const nextPicks = { ...state.picks, [playerId]: action.payload.pick };
    const nextTurn = state.players.find((id) => id !== playerId);
    let winnerId = null;
    if (Object.keys(nextPicks).length === 2) {
      const [p1, p2] = state.players;
      winnerId = nextPicks[p1] === nextPicks[p2] ? null : nextPicks[p1] > nextPicks[p2] ? p1 : p2;
    }

    return {
      newState: { ...state, picks: nextPicks, turn: nextTurn, winnerId },
      events: [{ type: "PICK_SUBMITTED", data: { playerId } }],
    };
  }

  onPlayerConnectionChange(state, playerId, status) {
    if (status !== "left") return null;
    const other = state.players.find((id) => id !== playerId) ?? null;
    return {
      newState: { ...state, winnerId: other },
      events: [{ type: "PLAYER_FORFEITED", data: { playerId } }],
    };
  }

  checkWinCondition(state) {
    if (Object.keys(state.picks).length < 2 && !state.winnerId) {
      return { ended: false };
    }
    const [p1, p2] = state.players;
    const scores = state.winnerId
      ? { [state.winnerId]: 1, [state.winnerId === p1 ? p2 : p1]: 0 }
      : { [p1]: 0.5, [p2]: 0.5 };
    return {
      ended: true,
      result: { winnerId: state.winnerId, reason: "high_pick", scores },
    };
  }

  getLegalActions(state, playerId) {
    if (this.checkWinCondition(state).ended || state.turn !== playerId) return [];
    return [{ pick: 3 }, { pick: 7 }, { pick: 10 }];
  }
}
`;

  const viteConfig = `import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "client",
  base: "./",
  define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: { outDir: "../dist", emptyOutDir: true, target: "es2022" },
}));
`;

  const clientJs = `import { createGameClient } from "@game-portal/dev-kit/game-client";

export async function mountGame({ gameId, apiBase = "", mode = ${JSON.stringify(template === "iframe" ? "iframe" : template === "ws" ? "ws" : "auto")} } = {}) {
  const params = new URLSearchParams(window.location.search);
  const client = createGameClient({
    gameId,
    mode,
    wsAuthUrl: params.get("wsAuthUrl"),
  });

  client.on("MATCH_STATE_UPDATE", (d) => console.log("State update:", d.gameState));
  client.on("MATCH_ENDED", (d) => console.log("Match ended:", d.result));

  if (client.mode === "iframe") {
    await client.ready();
  }
  return client;
}
`;

  const distHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${displayName}</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #09090b; color: #f4f4f5; padding: 20px; display: grid; gap: 12px; }
    .card { max-width: 480px; background: #18181b; border: 1px solid #27272a; border-radius: 10px; padding: 16px; display: grid; gap: 10px; }
    button { padding: 8px 12px; border-radius: 8px; border: 1px solid #3f3f46; background: #27272a; color: #fff; cursor: pointer; }
    button:disabled { opacity: 0.4; cursor: not-allowed; }
    input { padding: 8px 10px; border-radius: 8px; border: 1px solid #3f3f46; background: #09090b; color: #fff; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; }
    pre { margin: 0; font-size: 12px; color: #a1a1aa; white-space: pre-wrap; }
  </style>
</head>
<body>
  <div class="card">
    <h2 style="margin:0">${displayName}</h2>
    <div id="status">Connecting...</div>
    <div class="row" id="lobbyBtns">
      <button id="createBtn" type="button">Create Room</button>
      <input id="codeIn" placeholder="Room Code" style="width:120px" />
      <button id="joinBtn" type="button">Join</button>
      <button id="startBtn" type="button" hidden>Start Match</button>
    </div>
    <div class="row" id="pickBtns" hidden>
      <button data-pick="3" type="button">Pick 3</button>
      <button data-pick="7" type="button">Pick 7</button>
      <button data-pick="10" type="button">Pick 10</button>
    </div>
    <pre id="log"></pre>
  </div>
  <script type="module">
    const GAME_ID = ${JSON.stringify(gameId)};
    const params = new URLSearchParams(window.location.search);
    const inIframe = window.parent !== window && (params.has("frameId") || params.has("frame_id"));
    const statusEl = document.getElementById("status");
    const logEl = document.getElementById("log");
    const pickBtns = document.getElementById("pickBtns");
    const startBtn = document.getElementById("startBtn");
    const log = (msg) => { logEl.textContent = msg + "\\n" + logEl.textContent; };

    let seq = 0;
    let sendMove;
    let startAction;

    if (inIframe) {
      // Compatible with Parth's --panes UI / ConsoleSDK host shell without bundling
      const nonceFn = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()));
      const frameId = params.get("frameId") ?? params.get("frame_id") ?? "";
      const pending = new Map();
      const emitHandlers = new Map();
      const onEvt = (k, f) => emitHandlers.set(k, f);
      const sendCmd = (cmd, args = {}) => new Promise((res, rej) => {
        const nonce = nonceFn();
        pending.set(nonce, { res, rej });
        window.parent.postMessage([1, { cmd, args, nonce, frameId }], "*");
      });
      window.addEventListener("message", (ev) => {
        if (!Array.isArray(ev.data) || ev.data[0] !== 1) return;
        const d = ev.data[1];
        if (d.evt) return emitHandlers.get(d.evt)?.(d.data);
        const p = pending.get(d.nonce);
        if (p) { pending.delete(d.nonce); d.error ? p.rej(d.error) : p.res(d.data); }
      });
      window.parent.postMessage([0, { v: 1, frameId, clientId: GAME_ID, sdkVersion: "1.0.0", ...(params.get("token") ? { token: params.get("token") } : {}) }], "*");
      onEvt("READY", (d) => { statusEl.textContent = "Ready (" + (d.player?.displayName ?? "Player") + ") via iframe"; });
      onEvt("ROOM_STATE_UPDATE", (d) => { startBtn.hidden = (d.players?.length ?? 0) < 2; statusEl.textContent = "Room " + (d.roomId ?? "") + " (" + (d.players?.length ?? 0) + "/2)"; });
      onEvt("MATCH_JOINED", (d) => { pickBtns.hidden = false; startBtn.hidden = true; statusEl.textContent = d.initialState?.yourTurn ? "Your turn! Pick a number" : "Opponent's turn"; });
      onEvt("MATCH_STATE_UPDATE", (d) => { statusEl.textContent = d.gameState?.yourTurn ? "Your turn! Pick a number" : "Waiting for opponent..."; });
      onEvt("MATCH_ENDED", (d) => { pickBtns.hidden = true; statusEl.textContent = "Winner: " + (d.result?.winnerId ?? "Draw"); });
      document.getElementById("createBtn").onclick = async () => { const r = await sendCmd("CREATE_ROOM", { isPrivate: true, maxPlayers: 2 }); log("Room: " + (r.roomCode ?? r.roomId)); };
      document.getElementById("joinBtn").onclick = async () => { await sendCmd("JOIN_ROOM", { roomCode: document.getElementById("codeIn").value.trim() }); };
      startBtn.onclick = () => sendCmd("START_MATCH", {});
      sendMove = (pick) => sendCmd("SEND_ACTION", { actionId: nonceFn(), payload: { pick }, sequence: ++seq });
    } else {
      // Standalone Direct WebSocket flow via custom API (/play/rooms)
      const userId = crypto.randomUUID();
      let ws = null;
      const openWs = (wsAuthUrl) => {
        ws = new WebSocket(wsAuthUrl);
        ws.onmessage = (e) => {
          const msg = JSON.parse(e.data);
          log(msg.type + ": " + JSON.stringify(msg.data));
          if (msg.type === "HANDSHAKE_COMPLETE") statusEl.textContent = "WS connected!";
          if (msg.type === "ROOM_PLAYER_JOINED" || msg.type === "ROOM_JOINED") {
            const r = msg.data.room;
            startBtn.hidden = !(r?.host === userId && (r?.players?.length ?? 0) >= 2);
          }
          if (msg.type === "MATCH_JOINED" || msg.type === "MATCH_STATE_UPDATE") {
            startBtn.hidden = true;
            pickBtns.hidden = false;
            const st = msg.data.initialState ?? msg.data.gameState;
            statusEl.textContent = st?.yourTurn ? "Your turn! Pick a number" : "Waiting for opponent...";
          }
          if (msg.type === "MATCH_ENDED") { pickBtns.hidden = true; statusEl.textContent = "Winner: " + (msg.data.result?.winnerId ?? "Draw"); }
        };
      };
      statusEl.textContent = "Direct WS Ready (User: " + userId.slice(0, 8) + ")";
      document.getElementById("createBtn").onclick = async () => {
        const res = await fetch("/play/rooms", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
        const room = await res.json();
        log("Room created: " + room.roomId);
        openWs(room.wsAuthUrl);
      };
      document.getElementById("joinBtn").onclick = async () => {
        const code = document.getElementById("codeIn").value.trim().toUpperCase();
        const res = await fetch("/play/rooms/" + code + "/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }) });
        const data = await res.json();
        log("Joined room: " + data.roomId);
        openWs(data.wsAuthUrl);
      };
      startBtn.onclick = () => ws?.send(JSON.stringify({ type: "START_MATCH", data: {}, sequence: 0, timestamp: Date.now() }));
      sendMove = (pick) => {
        seq += 1;
        ws?.send(JSON.stringify({ type: "SEND_ACTION", data: { actionId: crypto.randomUUID(), sequence: seq, payload: { pick } }, sequence: seq, timestamp: Date.now() }));
      };
    }

    for (const btn of pickBtns.querySelectorAll("button[data-pick]")) {
      btn.onclick = () => sendMove(Number(btn.dataset.pick));
    }
  </script>
</body>
</html>
`;

  await fs.writeFile(path.join(targetDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  await fs.writeFile(path.join(targetDir, "vite.config.js"), viteConfig);
  await fs.writeFile(path.join(targetDir, "server/index.js"), serverCode);
  await fs.writeFile(path.join(targetDir, "client/src/main.js"), clientJs);
  await fs.writeFile(path.join(targetDir, "client/index.html"), distHtml);
  await fs.writeFile(path.join(targetDir, "dist/index.html"), distHtml);

  const created = [
    "package.json",
    "manifest.json",
    "vite.config.js",
    "server/index.js",
    "client/src/main.js",
    "client/index.html",
    "dist/index.html",
  ];

  if (includeApi) {
    const apiServerCode = `import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createGameServerClient } from "@game-portal/dev-kit/client";

const GAME_ID = ${JSON.stringify(gameId)};
const BRIDGE_URL = process.env.BRIDGE_URL ?? "http://127.0.0.1:4310";
const BRIDGE_TOKEN = process.env.BRIDGE_TOKEN ?? null;
const WS_AUTH_SECRET = process.env.WS_AUTH_SECRET ?? null;

const gs = createGameServerClient({
  url: BRIDGE_URL,
  bridgeToken: BRIDGE_TOKEN,
  wsAuthSecret: WS_AUTH_SECRET,
});

// Subscribe over HTTP+SSE bridge (zero Redis required!) and persist match results to your DB:
await gs.onEvent("game.finished", async (ev) => {
  const file = path.resolve("./saved-matches.json");
  const rows = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  rows.push({ matchId: ev.matchId, result: ev.result, endedAt: ev.endedAt });
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
});

const app = express();
app.use(express.json());
app.use(express.static(path.resolve("./dist")));

app.post("/play/rooms", async (req, res) => {
  try {
    const userId = req.body?.userId ?? crypto.randomUUID();
    const room = await gs.createRoom({ gameId: GAME_ID, userId });
    res.json(room);
  } catch (err) {
    res.status(err.status ?? 500).json({ error: err.message, code: err.code });
  }
});

app.post("/play/rooms/:roomId/join", async (req, res) => {
  try {
    const userId = req.body?.userId ?? crypto.randomUUID();
    const joined = await gs.mintJoinUrl({ roomId: req.params.roomId, userId });
    res.json(joined);
  } catch (err) {
    res.status(err.status ?? 500).json({ error: err.message, code: err.code });
  }
});

const port = Number(process.env.PORT ?? 8080);
app.listen(port, () => console.log(\`Custom API + Web UI on http://127.0.0.1:\${port} -> Bridge \${BRIDGE_URL}\`));
`;
    await fs.writeFile(path.join(targetDir, "api-server.mjs"), apiServerCode);
    created.push("api-server.mjs");
  }

  return { gameDir: targetDir, gameId, publicName: manifest.publicName, displayName, template, created };
}

// demo game-server for trying the websocket / webrtc transports with two browser clients
//
//   node test/demo/server.mjs [--mode webrtc|websocket] [--port 4100] [--host 127.0.0.1]
//   then open http://localhost:4100
//
// the realtime part is the real game-server code: createRealtimeTransport (RtcManager,
// FastPath, transport config switch), HandleMessage (size / allowlist / zod / phase checks,
// signaling commands), MessageDispatcher, ConnectionRegistry, and the real tic-tac-toe
// plugin running in a RoomRuntime. only these are replaced by small in-memory stand-ins, so
// nothing but node is needed (no redis, supabase, api or worker process):
//   - login + tickets: the socket url carries ?user=<name>&room=<code>
//   - rooms: a Map instead of redis
//   - the worker: the RoomRuntime runs in this process instead of behind the redis bus
// the browser side is the shell's sdk: apps/shell/src/socket/socketManager.js + rtcTransport.js
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const GS = path.join(ROOT, "apps/game-server");
const SDK_DIR = path.join(ROOT, "apps/shell/src/socket");
const PUBLIC_DIR = path.join(HERE, "public");
const imp = (p) => import(pathToFileURL(p).href);

const args = parseArgs(process.argv.slice(2));
const PORT = Number(args.port ?? process.env.PORT ?? 4100);
const HOST = args.host ?? process.env.HOST ?? "127.0.0.1";
const TRANSPORT_FILE = path.join(HERE, ".transport.json"); // git-ignored, rewritten by the mode switch

// quiet by default, LOG_LEVEL=debug shows the server's rtc / messages logs
process.env.LOG_LEVEL ??= "warn";

const { WebSocketServer } = await imp(path.join(GS, "node_modules/ws/wrapper.mjs"));
const { createRealtimeTransport } = await imp(path.join(GS, "src/transports/index.js"));
const { MessageDispatcher } = await imp(path.join(GS, "src/socket/MessageDispatcher.js"));
const { HandleMessage } = await imp(path.join(GS, "src/socket/messageHandlers/HandleMessage.js"));
const { ConnectionRegistry } = await imp(path.join(GS, "src/session/ConnectionRegistry.js"));
const { RoomRuntime } = await imp(path.join(GS, "src/workers/RoomRuntime.js"));
const { AppError, Errors } = await imp(path.join(ROOT, "packages/errors/index.js"));
const ttt = await imp(path.join(GS, "games/tic-tac-toe/1.0.0/server/index.js"));
const manifest = JSON.parse(fs.readFileSync(path.join(GS, "games/tic-tac-toe/1.0.0/manifest.json"), "utf8"));

// ---------- transport switch ----------
function writeTransportConfig(mode) {
  const config = {
    mode,
    webrtc: {
      fastMessages: ["MATCH_STATE_UPDATE"],
      inboundMessages: ["SEND_ACTION"],
      iceServers: [], // same machine / LAN: host candidates are enough
      connectTimeoutMs: 5000,
    },
  };
  fs.writeFileSync(TRANSPORT_FILE, JSON.stringify(config, null, 2));
}
writeTransportConfig(args.mode ?? "webrtc");

const registry = new ConnectionRegistry();
const transport = createRealtimeTransport({ configFile: TRANSPORT_FILE, watch: true });

// simulated packet loss on the DataChannel (both directions), set from the page
const sim = { loss: 0, droppedOut: 0, droppedIn: 0 };
// (outgoing: the session's channel is wrapped, so FastPath and its reliable tail run as usual;
// the native channel's methods are read-only, hence the proxy)
const lossyChannels = new WeakSet();
const realTrySend = transport.fastPath.trySend.bind(transport.fastPath);
transport.fastPath.trySend = (ws, type, message) => {
  const session = ws.rtc;
  if (session?.dc && !lossyChannels.has(session.dc)) {
    const dc = session.dc;
    const lossySend = (msg) => {
      if (Math.random() < sim.loss) {
        sim.droppedOut++;
        return true; // "sent", never arrives
      }
      return dc.sendMessage(msg);
    };
    session.dc = new Proxy(dc, {
      get: (target, key) => {
        if (key === "sendMessage") return lossySend;
        const value = target[key];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    lossyChannels.add(session.dc);
  }
  return realTrySend(ws, type, message);
};
const dispatcher = new MessageDispatcher(registry, transport.fastPath);

// ---------- rooms + the game (stand-ins for redis rooms and the worker) ----------
const game = {
  gameId: manifest.gameId,
  version: manifest.version,
  manifest,
  plugin: new ttt.default(),
  validatePayload: (payload) => {
    const parsed = ttt.actionSchema.safeParse(payload);
    return parsed.success ? { valid: true, data: parsed.data } : { valid: false, error: parsed.error.issues };
  },
};
const rooms = new Map(); // roomId -> { roomId, gameId, phase, host, players: [{playerId, isHost}], runtime }

function getRoom(roomId) {
  let room = rooms.get(roomId);
  if (!room) {
    room = { roomId, gameId: game.gameId, phase: "waiting", host: null, players: [], runtime: null, assignedWorkerId: "demo" };
    rooms.set(roomId, room);
  }
  return room;
}
const publicRoom = (room) => ({
  roomId: room.roomId,
  gameId: room.gameId,
  phase: room.phase,
  host: room.host,
  players: room.players.map(({ playerId, isHost }) => ({ playerId, isHost })),
});
const playerIds = (room) => room.players.map((p) => p.playerId);

function sendState(room, outcome, extra = {}) {
  for (const [userId, gameState] of Object.entries(outcome.views)) {
    dispatcher.sendTo(userId, "MATCH_STATE_UPDATE", {
      matchId: room.roomId,
      sequence: outcome.stateVersion,
      gameState,
      events: outcome.events ?? [],
      ...extra,
      timestamp: Date.now(),
    });
  }
}

function endMatch(room, reason, result) {
  room.runtime = null;
  // the real game-server leaves the room ENDED; the demo goes back to waiting so the host can rematch
  room.phase = "waiting";
  dispatcher.broadcast(playerIds(room), "MATCH_ENDED", { matchId: room.roomId, reason, result, endedAt: Date.now() });
}

function afterOutcome(room, outcome) {
  if (!outcome) return;
  sendState(room, outcome);
  if (outcome.win?.ended) endMatch(room, outcome.win.result.reason === "forfeit" ? "forfeit" : "completed", outcome.win.result);
}

const roomManager = { getRoomData: async (roomId) => getRoom(roomId) };
const matchService = {
  async startMatch(roomId) {
    const room = getRoom(roomId);
    if (room.players.length < manifest.playerConfig.minPlayers) {
      throw new AppError(Errors.NOT_ENOUGH_PLAYERS, { roomId, players: room.players.length });
    }
    room.runtime = new RoomRuntime({ roomId, game, playerIds: playerIds(room) });
    room.phase = "PLAYING";
    dispatcher.broadcast(playerIds(room), "MATCH_JOINED", {
      matchId: roomId,
      roomCode: roomId,
      gameId: room.gameId,
      playerIds: playerIds(room),
      startedAt: Date.now(),
    });
    sendState(room, { stateVersion: room.runtime.stateVersion, views: room.runtime.views(), events: [] });
  },
};
const workerRouter = {
  async forwardAction(room, userId, data) {
    const ack = room.runtime.applyAction(userId, data);
    const { detail: _detail, views: _views, events: _events, win: _win, stateVersion: _v, ...payload } = ack;
    dispatcher.sendTo(userId, "ACTION_RESULT", { roomId: room.roomId, ...payload, actionId: data.actionId });
    if (ack.accepted) afterOutcome(room, ack);
  },
};
const reconnectionManager = {
  async markLeft(roomId, userId) {
    const room = getRoom(roomId);
    afterOutcome(room, room.runtime?.connectionChange(userId, "left"));
  },
  async sendSnapshot(ws, room) {
    const { stateVersion, view } = room.runtime.snapshot(ws.userId);
    dispatcher.sendTo(ws.userId, "MATCH_STATE_UPDATE", {
      matchId: room.roomId,
      sequence: stateVersion,
      gameState: view,
      events: [],
      snapshot: true,
      timestamp: Date.now(),
    });
  },
};

const handler = new HandleMessage(roomManager, workerRouter, matchService, reconnectionManager, null, transport.commands());
const realHandle = handler.handleMsg.bind(handler);
handler.handleMsg = (ws, raw, source = "ws") => {
  if (source === "rtc" && Math.random() < sim.loss) {
    sim.droppedIn++;
    return; // lost on the channel
  }
  realHandle(ws, raw, source);
};
transport.setMessageHandler(handler);

// ---------- websocket ----------
const server = http.createServer(handleHttp);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://x");
  const user = cleanId(url.searchParams.get("user"));
  const roomId = cleanId(url.searchParams.get("room"))?.toUpperCase();
  if (url.pathname !== "/ws" || !user || !roomId) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, user, roomId));
});

function onConnection(ws, userId, roomId) {
  const room = getRoom(roomId);
  const known = room.players.some((p) => p.playerId === userId);
  if (!known) {
    if (room.phase !== "waiting" || room.players.length >= manifest.playerConfig.maxPlayers) {
      ws.close(4003, room.phase !== "waiting" ? "Match running" : "Room full");
      return;
    }
    room.players.push({ playerId: userId, isHost: room.players.length === 0 });
    room.host ??= userId;
  }
  ws.userId = userId;
  ws.roomId = roomId;

  const previous = registry.getSocketConnection(userId);
  registry.registerSocketConnection(userId, ws);
  if (previous && previous !== ws) previous.close(4001, "Replaced by a new connection");

  ws.on("message", (data) => handler.handleMsg(ws, data));
  ws.on("close", () => onClose(ws));

  send(ws, "HANDSHAKE_COMPLETE", { reassumptionToken: "demo" });
  send(ws, "ROOM_JOINED", { roomId, room: publicRoom(room), timestamp: Date.now() });
  for (const other of playerIds(room)) {
    if (other !== userId) dispatcher.sendTo(other, "ROOM_PLAYER_JOINED", { roomId, playerId: userId, room: publicRoom(room) });
  }
  // rejoin of a running match: full state
  if (room.phase === "PLAYING" && room.runtime) reconnectionManager.sendSnapshot(ws, room);
  console.log(`+ ${userId} joined ${roomId} (${room.players.length} player${room.players.length === 1 ? "" : "s"})`);
}

function onClose(ws) {
  transport.onSocketClosed(ws);
  if (!registry.delSocketConnection(ws.userId, ws)) return; // replaced by a newer socket
  const room = rooms.get(ws.roomId);
  if (!room) return;
  // a running match keeps the seat (reconnect with the same name); a waiting room frees it
  if (room.phase === "waiting") {
    room.players = room.players.filter((p) => p.playerId !== ws.userId);
    if (room.host === ws.userId) {
      room.host = room.players[0]?.playerId ?? null;
      if (room.players[0]) room.players[0].isHost = true;
    }
    if (room.players.length === 0) rooms.delete(room.roomId);
  }
  for (const other of playerIds(room)) {
    dispatcher.sendTo(other, "ROOM_PLAYER_LEFT", { roomId: room.roomId, playerId: ws.userId, room: publicRoom(room) });
  }
  console.log(`- ${ws.userId} left ${ws.roomId}`);
}

function send(ws, type, data) {
  if (ws.readyState === 1) ws.send(JSON.stringify({ type, data }));
}

// ---------- http: page, sdk, demo controls ----------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

async function handleHttp(req, res) {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/api/state" && req.method === "GET") {
      return json(res, 200, {
        transport: transport.getStats(),
        loss: sim.loss,
        droppedOut: sim.droppedOut,
        droppedIn: sim.droppedIn,
        channels: Object.fromEntries(registry.getAllSocketConnections().map((ws) => [ws.userId, Boolean(ws.rtc?.open)])),
        rooms: [...rooms.values()].map(publicRoom),
      });
    }
    if (url.pathname === "/api/mode" && req.method === "POST") {
      const { mode } = await body(req);
      if (!["websocket", "webrtc"].includes(mode)) return json(res, 400, { error: "mode must be websocket or webrtc" });
      writeTransportConfig(mode);
      console.log(`transport mode -> ${mode} (new connections, applies within ~1s)`);
      return json(res, 200, { mode });
    }
    if (url.pathname === "/api/loss" && req.method === "POST") {
      const { loss } = await body(req);
      sim.loss = Math.min(Math.max(Number(loss) || 0, 0), 0.9);
      return json(res, 200, { loss: sim.loss });
    }
    if (url.pathname === "/api/kill-channel" && req.method === "POST") {
      const { user } = await body(req);
      const ws = registry.getSocketConnection(user);
      if (!ws?.rtc?.dc) return json(res, 404, { error: "no open channel for that user" });
      ws.rtc.dc.close(); // the server side notices -> RTC_FALLBACK -> the client renegotiates
      return json(res, 200, { killed: user });
    }
    if (url.pathname.startsWith("/sdk/")) {
      return serveFile(res, SDK_DIR, url.pathname.slice("/sdk/".length));
    }
    return serveFile(res, PUBLIC_DIR, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
  } catch (err) {
    json(res, 500, { error: String(err?.message ?? err) });
  }
}

function serveFile(res, dir, name) {
  const file = path.resolve(dir, name);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return json(res, 404, { error: "not found" });
  }
  res.writeHead(200, { "content-type": `${MIME[path.extname(file)] ?? "text/plain"}; charset=utf-8`, "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

function json(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

function body(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(raw || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

function cleanId(value) {
  const v = String(value ?? "").trim();
  return /^[A-Za-z0-9_-]{1,24}$/.test(v) ? v : null;
}

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    if (list[i].startsWith("--")) out[list[i].slice(2)] = list[i + 1]?.startsWith("--") ? true : list[++i];
  }
  return out;
}

server.listen(PORT, HOST, () => {
  const shown = HOST === "0.0.0.0" ? "localhost" : HOST;
  console.log(`demo game-server on http://${shown}:${PORT}  (transport mode: ${transport.config.getMode()})`);
  console.log("open the page, connect both clients, start the match. Ctrl+C to stop.");
});

async function shutdown() {
  for (const ws of wss.clients) ws.close(1001, "Server shutting down");
  await transport.shutdown();
  server.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

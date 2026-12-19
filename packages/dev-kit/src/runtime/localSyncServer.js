// Clean-room in-memory room & WebSocket server for @parthgoyal123/dev-kit.
// Implements the public ConsoleSDK / shell WebSocket protocol with zero production backend imports.
import crypto from "node:crypto";
import http from "node:http";
import { WebSocketServer } from "ws";
import { DevKitError, ErrorDefs } from "./errors.js";
import { LocalPluginLoader } from "./pluginContext.js";
import { LocalRoomRuntime } from "./localRoomRuntime.js";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_WS_MESSAGE_BYTES = 10 * 1024;
const DEFAULT_TICKET_TTL_SEC = 20;
const DEFAULT_RESUME_TTL_SEC = 5 * 60 * 60;

export function validateRoomJoin(room, userId) {
  const player = room.players.find((p) => p.playerId === userId);
  if (player?.connectionStatus === "left") {
    throw new DevKitError(ErrorDefs.PLAYER_LEFT_MATCH, { roomId: room.roomId, userId });
  }
  const joinable =
    (room.phase === "waiting" && (player || room.players.length < room.maxPlayer)) ||
    ((room.phase === "PLAYING" || room.phase === "ENDED") && player);
  if (!joinable) {
    throw new DevKitError(
      room.phase === "waiting" ? ErrorDefs.ROOM_FULL : ErrorDefs.ROOM_NOT_JOINABLE,
      { roomId: room.roomId, userId, phase: room.phase },
    );
  }
}

class SingleUseTokenStore {
  constructor({ defaultTtlSec, invalidError, now = () => Date.now() }) {
    this.defaultTtlSec = defaultTtlSec;
    this.invalidError = invalidError;
    this.now = now;
    this.tokens = new Map();
    this.byUserRoom = new Map();
  }

  async saveToken(userId, roomId, token, ttlSec = this.defaultTtlSec) {
    const key = `${roomId}:${userId}`;
    const existing = this.byUserRoom.get(key);
    if (existing) this.tokens.delete(existing);
    this.tokens.set(token, { userId, roomId, expiresAt: this.now() + ttlSec * 1000 });
    this.byUserRoom.set(key, token);
    return token;
  }

  async consumeToken(token) {
    const entry = this.tokens.get(token);
    if (!entry) throw new DevKitError(this.invalidError);
    this.tokens.delete(token);
    const key = `${entry.roomId}:${entry.userId}`;
    if (this.byUserRoom.get(key) === token) this.byUserRoom.delete(key);
    if (this.now() > entry.expiresAt) throw new DevKitError(this.invalidError);
    return { userId: entry.userId, roomId: entry.roomId };
  }

  revoke(userId, roomId) {
    const key = `${roomId}:${userId}`;
    const existing = this.byUserRoom.get(key);
    if (existing) {
      this.tokens.delete(existing);
      this.byUserRoom.delete(key);
    }
  }
}

function generateRoomCode(existing) {
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = "";
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
    if (!existing.has(code)) return code;
  }
  throw new DevKitError(ErrorDefs.DEVKIT_RUNTIME_FAILED, { reason: "Could not allocate room code" });
}

function serializeRoom(room) {
  return {
    roomId: room.roomId,
    gameId: room.gameId,
    gameVersion: room.gameVersion,
    host: room.host,
    phase: room.phase,
    minPlayer: room.minPlayer,
    maxPlayer: room.maxPlayer,
    wsUrl: room.wsUrl,
    gameStartedAt: room.gameStartedAt ?? null,
    players: room.players.map((p) => ({
      playerId: p.playerId,
      isHost: p.playerId === room.host,
      joinedAt: p.joinedAt ?? room.createdAt ?? Date.now(),
      connectionStatus: p.connectionStatus,
    })),
  };
}

function sendJson(ws, type, data) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type, data }));
  }
}

export function createLocalSyncServer({ port = 0, host = "127.0.0.1", catalogUtils, gamesDir, now = () => Date.now() }) {
  const rooms = new Map();
  const socketsByRoom = new Map(); // roomId -> Map<userId, ws>
  const wsTickets = new SingleUseTokenStore({ defaultTtlSec: DEFAULT_TICKET_TTL_SEC, invalidError: ErrorDefs.WS_TICKET_INVALID, now });
  const resumeTokens = new SingleUseTokenStore({ defaultTtlSec: DEFAULT_RESUME_TTL_SEC, invalidError: ErrorDefs.WS_RESUME_TOKEN_INVALID, now });
  const loader = new LocalPluginLoader(catalogUtils, gamesDir, { contextOptions: { timeoutMs: 200 } });

  let actualPort = port;
  let publicWsUrl = `ws://${host}:${port}`;
  let httpServer = null;
  let wss = null;

  const roomStore = {
    async getRoom(roomId) {
      const room = rooms.get(roomId);
      if (!room || room.phase === "CLOSED") throw new DevKitError(ErrorDefs.ROOM_NOT_FOUND, { roomId });
      return serializeRoom(room);
    },
    async addRoom(roomId, data) {
      const existing = rooms.get(roomId);
      if (existing) Object.assign(existing, data);
      else rooms.set(roomId, { ...data });
    },
  };

  function roomSockets(roomId) {
    let map = socketsByRoom.get(roomId);
    if (!map) {
      map = new Map();
      socketsByRoom.set(roomId, map);
    }
    return map;
  }

  function broadcast(roomId, type, data, exceptUserId = null) {
    const map = socketsByRoom.get(roomId);
    if (!map) return;
    for (const [uid, ws] of map) {
      if (uid !== exceptUserId) sendJson(ws, type, data);
    }
  }

  function sendTo(roomId, userId, type, data) {
    sendJson(socketsByRoom.get(roomId)?.get(userId), type, data);
  }

  function clearTurnTimer(room) {
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
  }

  function sendViews(room, stateVersion, views, events = [], extra = {}) {
    const timestamp = now();
    for (const [uid, gameState] of Object.entries(views)) {
      sendTo(room.roomId, uid, "MATCH_STATE_UPDATE", {
        matchId: room.roomId,
        sequence: stateVersion,
        gameState,
        events,
        ...extra,
        timestamp,
      });
    }
  }

  function finishMatch(room, reason, result) {
    clearTurnTimer(room);
    room.phase = "ENDED";
    room.endedAt = now();
    broadcast(room.roomId, "MATCH_ENDED", {
      matchId: room.roomId,
      reason: reason ?? "completed",
      result: result ?? null,
      endedAt: room.endedAt,
    });
  }

  function scheduleTurnTimer(room) {
    clearTurnTimer(room);
    const turnConfig = room.manifest?.turnConfig;
    const runtime = room.runtime;
    if (!turnConfig || !runtime || runtime.ended || room.phase !== "PLAYING") return;
    const currentTurn = runtime.getCurrentTurn();
    if (!currentTurn) return;

    const timeoutMs = turnConfig.turnTimeoutSeconds * 1000;
    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      if (room.phase !== "PLAYING" || !room.runtime || room.runtime.ended) return;
      const activePlayer = room.runtime.getCurrentTurn();
      if (!activePlayer) return;
      let action = turnConfig.turnTimeoutAction;
      let warnings = 0;
      if (action === "afk_warning") {
        warnings = (room.afkWarnings.get(activePlayer) ?? 0) + 1;
        room.afkWarnings.set(activePlayer, warnings);
        if (turnConfig.afkWarningsBeforeForfeit && warnings >= turnConfig.afkWarningsBeforeForfeit) {
          action = "forfeit";
        }
      }
      try {
        const res = room.runtime.onTurnTimeout(activePlayer, action, warnings);
        if (res) {
          sendViews(room, res.stateVersion, res.views, res.events);
          if (res.win?.ended) {
            finishMatch(room, res.win.result?.reason ?? "timeout", res.win.result ?? null);
            return;
          }
        }
        scheduleTurnTimer(room);
      } catch {
        finishMatch(room, "server_error", null);
      }
    }, timeoutMs);
    room.turnTimer.unref?.();
  }

  async function handleStartMatch(room, userId) {
    if (room.host !== userId) return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.NOT_HOST.code });
    if (room.phase !== "waiting") return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WRONG_PHASE.code });
    if (room.players.length < room.minPlayer) {
      return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.NOT_ENOUGH_PLAYERS.code });
    }

    let game;
    try {
      game = await loader.get(room.gameId, room.gameVersion);
      const playerIds = room.players.map((p) => p.playerId);
      const runtime = new LocalRoomRuntime({ roomId: room.roomId, game, playerIds, settings: room.settings ?? {} });
      room.runtime?.dispose?.();
      room.runtime = runtime;
      room.manifest = game.manifest;
      room.afkWarnings = new Map();
      room.phase = "PLAYING";
      room.gameStartedAt = now();

      broadcast(room.roomId, "MATCH_JOINED", {
        matchId: room.roomId,
        roomCode: room.roomId,
        gameId: room.gameId,
        playerIds,
        startedAt: room.gameStartedAt,
      });
      sendViews(room, runtime.stateVersion, runtime.views(), []);

      if (runtime.ended) {
        finishMatch(room, runtime.reason, runtime.result);
      } else {
        scheduleTurnTimer(room);
      }
    } catch {
      game?.dispose?.();
      room.phase = "waiting";
      sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.GAME_ERROR.code });
    }
  }

  function handleSendAction(room, userId, data) {
    if (room.phase !== "PLAYING" || !room.runtime) {
      return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WRONG_PHASE.code });
    }
    const actionId = data?.actionId ?? crypto.randomUUID();
    const sequence = data?.sequence ?? 0;
    const payload = data?.payload;

    let res;
    try {
      res = room.runtime.applyAction(userId, { actionId, sequence, payload });
    } catch {
      sendTo(room.roomId, userId, "ACTION_RESULT", {
        roomId: room.roomId,
        actionId,
        sequence,
        accepted: false,
        errorCode: ErrorDefs.GAME_ERROR.code,
        reason: "Unexpected game plugin error",
      });
      finishMatch(room, "server_error", null);
      return;
    }

    sendTo(room.roomId, userId, "ACTION_RESULT", {
      roomId: room.roomId,
      actionId,
      sequence,
      accepted: res.accepted,
      ...(res.accepted ? {} : { errorCode: res.errorCode, reason: res.reason }),
    });

    if (!res.accepted) return;
    room.afkWarnings?.set(userId, 0);
    sendViews(room, res.stateVersion, res.views, res.events);
    if (res.win?.ended) {
      finishMatch(room, res.win.result?.reason ?? "completed", res.win.result ?? null);
    } else {
      scheduleTurnTimer(room);
    }
  }

  function handleGetMatch(room, userId) {
    if (!room.runtime || (room.phase !== "PLAYING" && room.phase !== "ENDED")) {
      return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WRONG_PHASE.code });
    }
    sendTo(room.roomId, userId, "MATCH_STATE_UPDATE", {
      matchId: room.roomId,
      sequence: room.runtime.stateVersion,
      gameState: room.runtime.viewFor(userId),
      events: [],
      snapshot: true,
      timestamp: now(),
    });
    if (room.phase === "ENDED") {
      sendTo(room.roomId, userId, "MATCH_ENDED", {
        matchId: room.roomId,
        reason: room.runtime.reason ?? "completed",
        result: room.runtime.result ?? null,
        endedAt: room.endedAt ?? now(),
      });
    }
  }

  function handlePlayerLeaveInMatch(room, userId, sendMatchLeft = false) {
    const player = room.players.find((p) => p.playerId === userId);
    if (!player) throw new DevKitError(ErrorDefs.NOT_IN_ROOM);
    if (player.connectionStatus === "left") throw new DevKitError(ErrorDefs.ALREADY_LEFT);
    player.connectionStatus = "left";
    resumeTokens.revoke(userId, room.roomId);

    const change = room.runtime?.onPlayerLeft(userId);
    if (change) {
      sendViews(room, change.stateVersion, change.views, change.events);
    }
    broadcast(room.roomId, "PLAYER_LEFT", { roomId: room.roomId, userId, reason: "voluntary", timestamp: now() }, userId);
    if (sendMatchLeft) sendTo(room.roomId, userId, "MATCH_LEFT", { matchId: room.roomId, reason: "voluntary", timestamp: now() });

    const ws = socketsByRoom.get(room.roomId)?.get(userId);
    if (ws) {
      socketsByRoom.get(room.roomId).delete(userId);
      ws.close(4002, "left");
    }

    if (change?.win?.ended) {
      finishMatch(room, change.win.result?.reason ?? "forfeit", change.win.result ?? null);
    }
  }

  const commands = {
    async execute({ command, userId, roomId, payload = {} }) {
      try {
        if (command === "CREATE_ROOM") {
          const { gameId, settings = {} } = payload;
          const entry = await catalogUtils.getGame(gameId).catch(() => null);
          if (!entry) throw new DevKitError(ErrorDefs.GAME_NOT_FOUND, { gameId });
          const version = entry.latestVersion ?? entry.version ?? "1.0.0";
          const manifest = entry.versions?.[version]?.manifest;
          const manifestMin = manifest?.playerConfig?.minPlayers ?? entry.minPlayers ?? entry.minPlayer ?? 2;
          const manifestMax = manifest?.playerConfig?.maxPlayers ?? entry.maxPlayers ?? entry.maxPlayer ?? 2;
          const minPlayer = settings.minPlayer ?? manifestMin;
          const maxPlayer = settings.maxPlayer ?? manifestMax;
          if (minPlayer < manifestMin || maxPlayer > manifestMax || minPlayer > maxPlayer) {
            throw new DevKitError(ErrorDefs.PLAYER_LIMITS_INVALID);
          }

          const code = generateRoomCode(rooms);
          const room = {
            roomId: code,
            gameId,
            gameVersion: version,
            manifest,
            host: userId,
            phase: "waiting",
            minPlayer,
            maxPlayer,
            settings,
            wsUrl: publicWsUrl,
            createdAt: now(),
            players: [{ playerId: userId, joinedAt: now(), connectionStatus: "connected" }],
            runtime: null,
            turnTimer: null,
            afkWarnings: new Map(),
          };
          rooms.set(code, room);
          return {
            ok: true,
            data: {
              roomId: code,
              gameId,
              gameVersion: version,
              maxPlayer,
              minPlayer,
              machineId: "devkit",
              wsUrl: publicWsUrl,
            },
          };
        }

        const room = rooms.get(roomId);
        if (!room || room.phase === "CLOSED") throw new DevKitError(ErrorDefs.ROOM_NOT_FOUND, { roomId });

        if (command === "LEAVE_ROOM") {
          const player = room.players.find((p) => p.playerId === userId);
          if (!player) throw new DevKitError(ErrorDefs.NOT_IN_ROOM);

          if (room.phase === "waiting" && room.host === userId) {
            room.phase = "CLOSED";
            clearTurnTimer(room);
            broadcast(roomId, "ROOM_CLOSED", { roomId, reason: "host_left", timestamp: now() });
            const map = socketsByRoom.get(roomId);
            if (map) {
              for (const ws of map.values()) ws.close(4004, "room_closed");
              socketsByRoom.delete(roomId);
            }
            room.runtime?.dispose?.();
            rooms.delete(roomId);
            return { ok: true, data: { roomId, closed: true, reason: "host_left" } };
          }

          if (room.phase === "waiting") {
            room.players = room.players.filter((p) => p.playerId !== userId);
            resumeTokens.revoke(userId, roomId);
            const ws = socketsByRoom.get(roomId)?.get(userId);
            if (ws) {
              socketsByRoom.get(roomId).delete(userId);
              ws.close(4002, "left");
            }
            broadcast(roomId, "ROOM_PLAYER_LEFT", { roomId, userId, timestamp: now() });
            return { ok: true, data: { roomId, left: true } };
          }

          if (room.phase === "PLAYING") {
            handlePlayerLeaveInMatch(room, userId, false);
            return { ok: true, data: { roomId, left: true } };
          }

          // ENDED phase: close socket cleanly
          const ws = socketsByRoom.get(roomId)?.get(userId);
          if (ws) {
            socketsByRoom.get(roomId).delete(userId);
            ws.close(4002, "left");
          }
          return { ok: true, data: { roomId, left: true } };
        }

        if (command === "KICK_PLAYER") {
          const { targetUserId, reason } = payload;
          if (room.host !== userId) throw new DevKitError(ErrorDefs.NOT_HOST);
          if (room.phase !== "waiting") throw new DevKitError(ErrorDefs.WRONG_PHASE);
          if (targetUserId === userId) throw new DevKitError(ErrorDefs.CANNOT_KICK_SELF);
          if (!room.players.some((p) => p.playerId === targetUserId)) throw new DevKitError(ErrorDefs.NOT_IN_ROOM);

          room.players = room.players.filter((p) => p.playerId !== targetUserId);
          resumeTokens.revoke(targetUserId, roomId);
          broadcast(roomId, "ROOM_PLAYER_KICKED", { roomId, userId: targetUserId, reason: reason ?? null, timestamp: now() });
          const ws = socketsByRoom.get(roomId)?.get(targetUserId);
          if (ws) {
            socketsByRoom.get(roomId).delete(targetUserId);
            ws.close(4003, "kicked");
          }
          return { ok: true, data: { roomId, kickedUserId: targetUserId } };
        }

        throw new DevKitError(ErrorDefs.COMMAND_BAD_REQUEST, { command });
      } catch (err) {
        return { ok: false, error: { code: err.code ?? ErrorDefs.INTERNAL_ERROR.code, reason: err.message } };
      }
    },
  };

  function handleWsMessage(room, userId, raw) {
    const bytes = typeof raw === "string" ? Buffer.byteLength(raw) : raw.byteLength;
    if (bytes > MAX_WS_MESSAGE_BYTES) {
      return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WS_MESSAGE_TOO_LARGE.code });
    }
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WS_INVALID_JSON.code });
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
      return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WS_INVALID_MESSAGE.code });
    }

    switch (msg.type) {
      case "START_MATCH":
        void handleStartMatch(room, userId);
        break;
      case "SEND_ACTION":
        handleSendAction(room, userId, msg.data);
        break;
      case "GET_MATCH":
        handleGetMatch(room, userId);
        break;
      case "LEAVE_MATCH":
        if (room.phase !== "PLAYING") return sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WRONG_PHASE.code });
        try { handlePlayerLeaveInMatch(room, userId, true); }
        catch (err) { sendTo(room.roomId, userId, "ERROR", { code: err.code ?? ErrorDefs.INTERNAL_ERROR.code }); }
        break;
      case "CLIENT_SUSPENDED":
      case "CLIENT_RESUMED":
        break;
      case "RTC_OFFER":
      case "RTC_ICE_CANDIDATE":
      case "RTC_CLOSE":
        sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.RTC_DISABLED.code });
        break;
      default:
        sendTo(room.roomId, userId, "ERROR", { code: ErrorDefs.WS_UNSUPPORTED_COMMAND.code });
    }
  }

  async function start() {
    httpServer = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok", mode: "devkit" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    wss = new WebSocketServer({ noServer: true });

    httpServer.on("upgrade", async (req, socket, head) => {
      const reject = (status, code) => {
        socket.write(`HTTP/1.1 ${status} Unauthorized\r\nX-Error-Code: ${code}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
      };
      try {
        const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
        if (url.pathname !== "/ws") return reject(401, ErrorDefs.WS_INVALID_PATH.code);
        const ticket = url.searchParams.get("token");
        const resume = url.searchParams.get("resume");
        if (!ticket && !resume) return reject(401, ErrorDefs.WS_TOKEN_MISSING.code);

        const auth = ticket ? await wsTickets.consumeToken(ticket) : await resumeTokens.consumeToken(resume);
        const room = rooms.get(auth.roomId);
        if (!room || room.phase === "CLOSED") return reject(404, ErrorDefs.ROOM_NOT_FOUND.code);
        validateRoomJoin(room, auth.userId);

        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, auth);
        });
      } catch (err) {
        reject(err.status ?? 401, err.code ?? ErrorDefs.WS_TICKET_INVALID.code);
      }
    });

    wss.on("connection", async (ws, { userId, roomId }) => {
      const room = rooms.get(roomId);
      if (!room || room.phase === "CLOSED") {
        ws.close(4004, "room_closed");
        return;
      }

      const map = roomSockets(roomId);
      const previous = map.get(userId);
      if (previous && previous !== ws) {
        map.delete(userId);
        previous.close(4001, "replaced");
      }
      map.set(userId, ws);

      let player = room.players.find((p) => p.playerId === userId);
      let isNew = false;
      if (!player) {
        player = { playerId: userId, joinedAt: now(), connectionStatus: "connected" };
        room.players.push(player);
        isNew = true;
      } else {
        player.connectionStatus = "connected";
      }

      const reassumptionToken = crypto.randomBytes(24).toString("hex");
      await resumeTokens.saveToken(userId, roomId, reassumptionToken);

      sendJson(ws, "HANDSHAKE_COMPLETE", { reassumptionToken });
      sendJson(ws, "ROOM_JOINED", { roomId, room: serializeRoom(room), timestamp: now() });

      if (isNew) {
        broadcast(roomId, "ROOM_PLAYER_JOINED", { roomId, userId, room: serializeRoom(room), timestamp: now() }, userId);
      }

      if ((room.phase === "PLAYING" || room.phase === "ENDED") && room.runtime) {
        handleGetMatch(room, userId);
      }

      ws.on("message", (raw) => handleWsMessage(room, userId, raw));
      ws.on("close", () => {
        if (map.get(userId) === ws) map.delete(userId);
      });
    });

    await new Promise((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(port, host, () => {
        httpServer.removeListener("error", reject);
        actualPort = httpServer.address().port;
        publicWsUrl = `ws://${host}:${actualPort}`;
        resolve();
      });
    });
    return { port: actualPort, wsUrl: publicWsUrl };
  }

  async function stop() {
    for (const room of rooms.values()) {
      clearTurnTimer(room);
      room.runtime?.dispose?.();
    }
    rooms.clear();
    for (const map of socketsByRoom.values()) {
      for (const ws of map.values()) ws.terminate();
    }
    socketsByRoom.clear();
    if (wss) {
      await new Promise((resolve) => wss.close(resolve));
      wss = null;
    }
    if (httpServer) {
      await new Promise((resolve) => {
        httpServer.close(resolve);
        httpServer.closeAllConnections?.();
      });
      httpServer = null;
    }
  }

  return {
    commands,
    roomStore,
    wsTickets,
    get publicWsUrl() { return publicWsUrl; },
    start,
    stop,
  };
}

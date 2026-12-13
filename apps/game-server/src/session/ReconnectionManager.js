import crypto from "crypto";
import WebSocket from "ws";
import { TIMINGS } from "./connectionTimings.js";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("reconnect");

// connection state machine of the players of a running match (files/newInfra.txt)
//
//   connected --(close / missed pong)--> soft_ghost        game NOT told, probe every 1-2s
//   connected --(CLIENT_SUSPENDED)-----> soft_ghost        app in the background, no probing
//   soft_ghost --(pong / new socket)---> connected         full state pushed on a new socket
//   soft_ghost --(CLIENT_RESUMED)------> connected         the suspended socket is back in front
//   soft_ghost --(8-10s)---------------> hard_ghost        socket dropped, others + game told
//   hard_ghost --(new socket)----------> connected         others + game told, full state pushed
//   hard_ghost --(30s afk)-------------> left              same as leaving
//   any        --(leave)---------------> left              token revoked, never comes back
//
// every transition checks the current status first, so a timer firing at the same
// moment as a reconnect cannot move the player to the wrong state
export class ReconnectionManager {
  #players = new Map(); // roomId:userId -> { status, ws, softTimer, probeTimer, hardTimer }
  #tokens = new Map(); // roomId:userId -> current reassumption token

  constructor({ roomManager, connectionRegistry, dispatcher, workerRouter, tokenRepo, timings = TIMINGS }) {
    this.stopped=false;
    this.roomManager = roomManager;
    this.connectionRegistry = connectionRegistry;
    this.dispatcher = dispatcher;
    this.workerRouter = workerRouter;
    this.tokenRepo = tokenRepo;
    this.timings = { ...TIMINGS, ...timings };
  }

  // single reassumption token per player, a new one revokes the previous one
  async issueToken(userId, roomId) {
    const key = this.#key(roomId, userId);
    const previous = this.#tokens.get(key);
    const token = crypto.randomBytes(32).toString("hex");
    await this.tokenRepo.saveSession(token, { userId, roomId }, this.timings.REASSUMPTION_TOKEN_TTL_SEC);
    this.#tokens.set(key, token);
    if (previous) await this.tokenRepo.revokeToken(previous).catch(() => {});
    return token;
  }

  // the socket of a player in a running match closed or stopped answering pings
  async onSocketLost(ws, cause) {
    if(this.stopped)return;
    const { roomId, userId } = ws;
    if (cause === "heartbeat" && this.connectionRegistry.getSocketConnection(userId) !== ws) return;
    const entry = this.#entry(roomId, userId);
    if (entry.status !== "connected") return;

    entry.status = "soft_ghost";
    entry.suspendedWs = null;
    ws.ghost = true;
    log.debug({ roomId, userId, cause }, "soft ghost");
    await this.roomManager.setPlayerStatus(roomId, userId, "soft_ghost");
    if(this.stopped)return;

    // socket still open (missed pong): keep probing, a pong brings the player straight back
    if (cause === "heartbeat" && ws.readyState === WebSocket.OPEN) {
      entry.ws = ws;
      ws.ping();
      entry.probeTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, this.timings.PROBE_INTERVAL_MS);
    }
    entry.softTimer = setTimeout(() => {
      this.#toHardGhost(roomId, userId).catch((err) => log.fail(err, "hard ghost failed", { roomId, userId }));
    }, this.timings.SOFT_GHOST_MS);
  }

  stop() {
    this.stopped=true;
    for(const entry of this.#players.values())this.#clearTimers(entry);
    this.#players.clear();this.#tokens.clear();
  }

  // the client says its app went to the background (CLIENT_SUSPENDED): soft ghost right away,
  // instead of after a missed heartbeat. No probing: a background tab still answers pings, which
  // would end the ghost at once. CLIENT_RESUMED (or a new socket) brings the player back; past
  // the soft ghost time the socket is dropped like any other and the client reconnects.
  async onSuspended(ws) {
    if(this.stopped)return;
    const { roomId, userId } = ws;
    const entry = this.#entry(roomId, userId);
    if (entry.status !== "connected") return;
    entry.status = "soft_ghost";
    entry.suspendedWs = ws;
    ws.ghost = true;
    log.debug({ roomId, userId }, "soft ghost (client suspended)");
    await this.roomManager.setPlayerStatus(roomId, userId, "soft_ghost");
    if(this.stopped)return;
    entry.softTimer = setTimeout(() => {
      this.#toHardGhost(roomId, userId).catch((err) => log.fail(err, "hard ghost failed", { roomId, userId }));
    }, this.timings.SOFT_GHOST_MS);
  }

  async onResumed(ws) {
    const entry = this.#players.get(this.#key(ws.roomId, ws.userId));
    if (!entry || entry.status !== "soft_ghost" || entry.suspendedWs !== ws) return;
    this.#clearTimers(entry);
    entry.status = "connected";
    entry.suspendedWs = null;
    ws.ghost = false;
    await this.roomManager.setPlayerStatus(ws.roomId, ws.userId, "connected");
    log.debug({ roomId: ws.roomId, userId: ws.userId }, "client resumed, connected again");
  }

  // pong during soft ghost: nothing happened as far as anyone knows
  async onPong(ws) {
    const entry = this.#players.get(this.#key(ws.roomId, ws.userId));
    if (!entry || entry.status !== "soft_ghost" || entry.ws !== ws) return;
    this.#clearTimers(entry);
    entry.status = "connected";
    entry.ws = null;
    ws.ghost = false;
    await this.roomManager.setPlayerStatus(ws.roomId, ws.userId, "connected");
    log.debug({ roomId: ws.roomId, userId: ws.userId }, "soft ghost answered, connected again");
  }

  // a new socket of a player of a running match (reassumption token or a new ticket)
  async onReconnected(ws, room) {
    const { roomId, userId } = ws;
    const entry = this.#players.get(this.#key(roomId, userId));
    const previous = entry?.status ?? "connected";
    if (entry) {
      this.#clearTimers(entry);
      entry.status = "connected";
      entry.ws = null;
      entry.suspendedWs = null;
    }
    await this.roomManager.setPlayerStatus(roomId, userId, "connected");
    log.info({ roomId, userId, previous }, "reconnected");

    if (previous === "hard_ghost") {
      this.dispatcher.broadcast(this.#others(room, userId), "PLAYER_CONNECTION_RESTORED", {
        roomId,
        userId,
        timestamp: Date.now(),
      });
      await this.workerRouter
        .playerStatus(room, userId, "reconnected")
        .catch((err) => log.fail(err, "status to worker failed", { roomId, userId }));
    }
    // the full state after any gap (actions buffered by the sdk are deduped by sequence)
    await this.sendSnapshot(ws, room);
  }

  // full state of the match for one player (also GET_MATCH)
  async sendSnapshot(ws, room) {
    try {
      const { stateVersion, view } = await this.workerRouter.getSnapshot(room, ws.userId);
      this.dispatcher.sendTo(ws.userId, "MATCH_STATE_UPDATE", {
        matchId: room.roomId,
        sequence: stateVersion,
        gameState: view,
        events: [],
        snapshot: true,
        timestamp: Date.now(),
      });
    } catch (err) {
      const error = toAppError(err, Errors.SNAPSHOT_UNAVAILABLE, { roomId: room.roomId, userId: ws.userId });
      log.fail(error, "snapshot failed", { roomId: room.roomId, userId: ws.userId }, "warn");
      this.dispatcher.sendTo(ws.userId, "ERROR", new AppError(Errors.SNAPSHOT_UNAVAILABLE).toClient());
    }
  }

  // the player gives up their seat: no token, no rejoin, the game decides what it means
  // reason: "voluntary" (left) | "disconnect" (afk window ran out)
  async markLeft(roomId, userId, reason) {
    const key = this.#key(roomId, userId);
    const entry = this.#entry(roomId, userId);
    if (entry.status === "left") return false;
    this.#clearTimers(entry);
    entry.status = "left";
    entry.ws = null;

    const token = this.#tokens.get(key);
    this.#tokens.delete(key);
    await this.tokenRepo.revokeToken(token).catch(() => {});

    const room = await this.roomManager.setPlayerStatus(roomId, userId, "left");
    log.info({ roomId, userId, reason }, "player left the match");

    const ws = this.connectionRegistry.getSocketConnection(userId);
    if (ws && ws.roomId === roomId) {
      this.dispatcher.sendTo(userId, "MATCH_LEFT", { matchId: roomId, reason, timestamp: Date.now() });
      ws.skipRoomCleanup = true;
      ws.close(4002, "Left the match");
    }
    this.dispatcher.broadcast(this.#others(room, userId), "PLAYER_LEFT", {
      roomId,
      userId,
      reason,
      timestamp: Date.now(),
    });
    await this.workerRouter
      .playerStatus(room, userId, "left")
      .catch((err) => log.fail(err, "status to worker failed", { roomId, userId }));

    // nobody left to play: stop the game instead of keeping it on the worker forever
    if (room.players.every((p) => p.connectionStatus === "left")) {
      this.workerRouter.endRoom(room).catch(() => {});
      await this.roomManager.endMatch(roomId);
      this.forgetRoom(roomId);
    }
    return true;
  }

  // match over: no ghost timer of this room may fire any more
  forgetRoom(roomId) {
    for (const [key, entry] of this.#players) {
      if (key.startsWith(`${roomId}:`)) {
        this.#clearTimers(entry);
        this.#players.delete(key);
      }
    }
  }

  async #toHardGhost(roomId, userId) {
    const entry = this.#players.get(this.#key(roomId, userId));
    if (entry?.status !== "soft_ghost") return;
    this.#clearTimers(entry);
    entry.status = "hard_ghost";

    // the probed (missed pong) or suspended socket is still open: drop it
    const open = entry.ws ?? entry.suspendedWs;
    if (open) {
      open.skipRoomCleanup = true;
      this.connectionRegistry.delSocketConnection(userId, open);
      open.terminate();
      entry.ws = null;
      entry.suspendedWs = null;
    }

    const room = await this.roomManager.setPlayerStatus(roomId, userId, "hard_ghost");
    log.info({ roomId, userId }, "hard ghost, others told");
    this.dispatcher.broadcast(this.#others(room, userId), "PLAYER_CONNECTION_LOST", {
      roomId,
      userId,
      timestamp: Date.now(),
    });
    await this.workerRouter
      .playerStatus(room, userId, "hard_ghost")
      .catch((err) => log.fail(err, "status to worker failed", { roomId, userId }));

    if(this.stopped)return;
    entry.hardTimer = setTimeout(() => {
      this.markLeft(roomId, userId, "disconnect").catch((err) => log.fail(err, "afk leave failed", { roomId, userId }));
    }, this.timings.HARD_GHOST_MS);
  }

  #entry(roomId, userId) {
    const key = this.#key(roomId, userId);
    if (!this.#players.has(key)) {
      this.#players.set(key, { status: "connected", ws: null, softTimer: null, probeTimer: null, hardTimer: null });
    }
    return this.#players.get(key);
  }

  #clearTimers(entry) {
    clearTimeout(entry.softTimer);
    clearInterval(entry.probeTimer);
    clearTimeout(entry.hardTimer);
    entry.softTimer = entry.probeTimer = entry.hardTimer = null;
  }

  #others(room, userId) {
    return room.players.map((p) => p.playerId).filter((id) => id !== userId);
  }

  #key(roomId, userId) {
    return `${roomId}:${userId}`;
  }
}

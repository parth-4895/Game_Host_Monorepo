import WebSocket from "ws";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("connection");

// central hub for a ws once the upgrade is done:
// joins the room, issues the reassumption token, registers the socket and its events
// a socket of a running match (rejoin / reconnect) is handed to the ReconnectionManager
export class ConnectionManager {
  // hooks (optional): { onSocketClosed(ws) } eg. the webrtc transport closing the socket's peer
  constructor(connectionRegistry, reconnectionManager, roomManager, messageHandler, hooks = {}) {
    this.hooks = hooks;
    this.connectionRegistry = connectionRegistry;
    this.reconnectionManager = reconnectionManager;
    this.roomManager = roomManager;
    this.messageHandler = messageHandler;
  }

  async handleConnection(ws) {
    const { userId, roomId } = ws;
    if (!userId || !roomId) {
      throw new AppError(Errors.WS_SOCKET_WITHOUT_IDS, { userId, roomId });
    }

    let joinedRoom = null;
    try {
      // room validation happens here (exists, capacity, phase, not left) before anything is issued
      const room = await this.roomManager.joinRoom(roomId, userId);
      joinedRoom = room;
      ws.gameId = room.gameId;
      ws.isAlive = true;

      const reassumptionToken = await this.reconnectionManager.issueToken(userId, roomId);

      if (ws.readyState !== WebSocket.OPEN) {
        throw new AppError(Errors.WS_CLOSED_DURING_HANDSHAKE, { userId, roomId });
      }

      const previous = this.connectionRegistry.getSocketConnection(userId);
      this.connectionRegistry.registerSocketConnection(userId, ws);
      this.#registerEvents(ws);
      if (previous && previous !== ws) {
        // same user opened a new socket, the old one is stale
        previous.close(4001, "Replaced by a new connection");
      }

      // these are the only messages sent directly, the rest go through the message dispatcher
      this.#send(ws, "HANDSHAKE_COMPLETE", { reassumptionToken });
      this.#send(ws, "ROOM_JOINED", {
        roomId,
        room,
        timestamp: Date.now(),
      });

      // the players already waiting in the room learn who joined (the lobby shows them, the host can start)
      if (room.phase === "waiting") {
        const joined = JSON.stringify({ type: "ROOM_PLAYER_JOINED", data: { roomId, userId, room, timestamp: Date.now() } });
        for (const player of room.players) {
          if (player.playerId === userId) continue;
          const other = this.connectionRegistry.getSocketConnection(player.playerId);
          if (other?.roomId === roomId && other.readyState === WebSocket.OPEN) other.send(joined);
        }
      }

      log.info({ userId, roomId, phase: room.phase, replaced: Boolean(previous && previous !== ws) }, "connected");
      if (room.phase === "PLAYING") {
        await this.reconnectionManager.onReconnected(ws, room);
      }
    } catch (err) {
      // expected refusals (room full, left the match, ...) keep their own code
      const error = toAppError(err, Errors.WS_JOIN_FAILED, { userId, roomId });
      log.fail(error, "join refused", { userId, roomId }, error.status >= 500 ? "error" : "info");
      if (joinedRoom?.phase === "waiting") {
        await this.roomManager
          .handleDisconnect(userId, roomId)
          .catch((e) => log.fail(e, "join rollback failed", { userId, roomId }));
      }
      if (ws.readyState === WebSocket.OPEN) {
        this.#send(ws, "ERROR", error.toClient());
        ws.close(1011, error.code);
      }
    }
  }

  #registerEvents(ws) {
    ws.on("message", (data) => {
      if (!this.messageHandler) return;
      this.messageHandler.handleMsg(ws, data);
    });

    ws.on("close", () => {
      try {
        this.hooks.onSocketClosed?.(ws);
      } catch (err) {
        log.fail(err, "socket close hook failed", { userId: ws.userId });
      }
      this.#handleClose(ws).catch((err) =>
        log.fail(err, "close handling failed", { userId: ws.userId, roomId: ws.roomId }),
      );
    });

    ws.on("error", (err) => {
      log.fail(err, "socket error", { userId: ws.userId, roomId: ws.roomId }, "warn");
    });

    ws.on("pong", () => {
      ws.isAlive = true;
      if (ws.ghost) {
        this.reconnectionManager
          .onPong(ws)
          .catch((err) => log.fail(err, "pong handling failed", { userId: ws.userId }));
      }
    });
  }

  // closes a user's socket on purpose (kicked, left, room closed); the room was
  // already updated by the caller so the close must not touch the room again
  // only closes it if that socket belongs to the given room
  closeUserSocket(userId, roomId, code, reason) {
    const ws = this.connectionRegistry.getSocketConnection(userId);
    if (!ws || ws.roomId !== roomId) return false;
    ws.skipRoomCleanup = true;
    ws.close(code, reason);
    return true;
  }

  async #handleClose(ws) {
    // a stale socket (already replaced) must not touch the room
    if (!this.connectionRegistry.delSocketConnection(ws.userId, ws)) return;
    log.debug({ userId: ws.userId, roomId: ws.roomId, onPurpose: Boolean(ws.skipRoomCleanup) }, "socket closed");
    if (ws.skipRoomCleanup) return;

    const room = await this.roomManager.getRoomData(ws.roomId).catch(() => null);
    if (!room) return;
    if (room.phase === "PLAYING") {
      await this.reconnectionManager.onSocketLost(ws, "close");
      return;
    }
    await this.roomManager.handleDisconnect(ws.userId, ws.roomId);
  }

  #send(ws, type, data) {
    ws.send(JSON.stringify({ type, data }));
  }
}

import WebSocket from "ws";

// central hub for a ws once the upgrade is done:
// joins the room, issues the reassumption token, registers the socket and its events
// a socket of a running match (rejoin / reconnect) is handed to the ReconnectionManager
export class ConnectionManager {
  constructor(connectionRegistry, reconnectionManager, roomManager, messageHandler) {
    this.connectionRegistry = connectionRegistry;
    this.reconnectionManager = reconnectionManager;
    this.roomManager = roomManager;
    this.messageHandler = messageHandler;
  }

  async handleConnection(ws) {
    const { userId, roomId } = ws;
    if (!userId || !roomId) {
      throw new Error(
        "[connectionManager]: userid and roomid cannot be empty in handleconnection",
      );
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
        throw new Error(
          "[connectionManager]: socket closed before the handshake completed",
        );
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

      if (room.phase === "PLAYING") {
        await this.reconnectionManager.onReconnected(ws, room);
      }
    } catch (err) {
      console.error(
        `[ConnectionManager]: flow failed for ${userId} for ${roomId} - ${err.message}`,
      );
      if (joinedRoom?.phase === "waiting") {
        await this.roomManager
          .handleDisconnect(userId, roomId)
          .catch((e) => console.error("[ConnectionManager]: rollback failed", e));
      }
      if (ws.readyState === WebSocket.OPEN) {
        this.#send(ws, "ERROR", { code: "JOIN_FAILED", message: "Failed to connect to room" });
        ws.close(1011, "Initialization Failed");
      }
    }
  }

  #registerEvents(ws) {
    ws.on("message", (data) => {
      if (!this.messageHandler) return;
      this.messageHandler.handleMsg(ws, data);
    });

    ws.on("close", () => {
      this.#handleClose(ws).catch((err) =>
        console.error("[ConnectionManager]: error on close", err),
      );
    });

    ws.on("error", (err) => {
      console.error(`[ConnectionManager]: socket error for ${ws.userId}`, err);
    });

    ws.on("pong", () => {
      ws.isAlive = true;
      if (ws.ghost) {
        this.reconnectionManager
          .onPong(ws)
          .catch((err) => console.error("[ConnectionManager]: pong handling failed", err));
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

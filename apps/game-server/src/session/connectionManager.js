import jwt from "jsonwebtoken";
import WebSocket from "ws";
import { env } from "@game-portal/config";
const WS_AUTH_RECONNECT_SECRET = env.WS_AUTH_RECONNECT_SECRET;
export class connectionManager {
  constructor(
    connectionRegistry,
    redisSessionRepo,
    roomManager,
    messagedispatcher,
  ) {
    this.connectionRegistry = connectionRegistry;
    this.redisSessionRepo = redisSessionRepo;
    this.roomManager = roomManager;
    this.messagedispatcher = messagedispatcher;
  }
  async handleConnection(ws) {
    const { userId, roomId } = ws;
    if (!userId || !roomId) {
      throw new Error(
        "[connectionManager]: userid and roomid cannot be empty in handleconnection",
      );
    }
    try {
      const reAssumptionToken = jwt.sign(
        { userId, roomId },
        WS_AUTH_RECONNECT_SECRET,
        { expiresIn: "5h" },
      );
      if (ws.readystate != WebSocket.OPEN) {
        socket.destroy();
        throw new Error(
          "[connectionManager]: socket not opened due to some reason closing socket",
        );
      }
      ws.send(
        // this is the only message that will be send directly without zod validations and other validations
        JSON.stringify({
          event: "HANDSHAKE_COMPLETE",
          payload: { reassumptionToken },
        }),
      );
      await Promise.all([
        this.redisSessionRepo.saveSession(reassumptionToken, {
          userId,
          roomId,
        }),
        this.roomManager.joinRoom(roomId, userId),
      ]);
      this.connectionRegistry.registerSocketConnection(userId, ws);
      const message = {
        evnet: "ROOM_JOINED",
        payload: { roomId, message: `${userId} joined the game` },
      };

      await this.messagedispatcher.sendMessage(ws, message);
    } catch (err) {}
  }
}

import WebSocket from "ws";
import { getLogger } from "@game-portal/observability";

const log = getLogger("dispatcher");

// message sender and broadcaster: every server -> client message after the
// handshake goes out through here as { type, data }
// fastPath (optional, webrtc transport): may send a message over the player's
// DataChannel instead; when it does not, the websocket is used as always
export class MessageDispatcher {
  constructor(connectionRegistry, fastPath = null) {
    this.connectionRegistry = connectionRegistry;
    this.fastPath = fastPath;
  }

  // returns false when the player has no open socket (message is dropped)
  sendTo(userId, type, data) {
    const ws = this.connectionRegistry.getSocketConnection(userId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      log.trace({ userId, type }, "not connected, message dropped");
      return false;
    }
    const message = JSON.stringify({ type, data });
    if (this.fastPath?.trySend(ws, type, message)) {
      return true;
    }
    ws.send(message);
    log.trace({ userId, type }, "message out");
    return true;
  }

  broadcast(userIds, type, data) {
    for (const userId of userIds) {
      this.sendTo(userId, type, data);
    }
  }
}

import WebSocket from "ws";
import { getLogger } from "@game-portal/observability";

const log = getLogger("dispatcher");

// message sender and broadcaster: every server -> client message after the
// handshake goes out through here as { type, data }
export class MessageDispatcher {
  constructor(connectionRegistry) {
    this.connectionRegistry = connectionRegistry;
  }

  // returns false when the player has no open socket (message is dropped)
  sendTo(userId, type, data) {
    const ws = this.connectionRegistry.getSocketConnection(userId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      log.trace({ userId, type }, "not connected, message dropped");
      return false;
    }
    ws.send(JSON.stringify({ type, data }));
    log.trace({ userId, type }, "message out");
    return true;
  }

  broadcast(userIds, type, data) {
    for (const userId of userIds) {
      this.sendTo(userId, type, data);
    }
  }
}

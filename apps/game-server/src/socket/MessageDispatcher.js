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
  // a message of a room (data.roomId / data.matchId) only goes to a socket of that room: a user
  // who still has a seat in room A (ghost, up to the afk window) but already plays in room B must
  // not get A's events on B's socket. messages without a room (eg. ERROR) go to the user's socket
  sendTo(userId, type, data) {
    const ws = this.connectionRegistry.getSocketConnection(userId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      log.trace({ userId, type }, "not connected, message dropped");
      return false;
    }
    const roomId = data?.roomId ?? data?.matchId;
    if (roomId && ws.roomId !== roomId) {
      log.debug({ userId, type, roomId, socketRoomId: ws.roomId }, "socket belongs to another room, message dropped");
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

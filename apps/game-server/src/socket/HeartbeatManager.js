import { TIMINGS } from "../session/connectionTimings.js";
import { getLogger } from "@game-portal/observability";

const log = getLogger("heartbeat");

// pings every socket each round; a socket that did not answer the previous ping:
// - running match: handed to the ReconnectionManager (soft ghost, it probes from there)
// - otherwise: terminated, the close handler cleans up the room
export class HeartbeatManager {
  #timer = null;

  constructor({ connectionRegistry, roomManager, reconnectionManager, intervalMs = TIMINGS.HEARTBEAT_INTERVAL_MS }) {
    this.connectionRegistry = connectionRegistry;
    this.roomManager = roomManager;
    this.reconnectionManager = reconnectionManager;
    this.intervalMs = intervalMs;
  }

  start() {
    this.#timer = setInterval(() => {
      this.#round().catch((err) => log.fail(err, "heartbeat round failed"));
    }, this.intervalMs);
  }

  stop() {
    clearInterval(this.#timer);
  }

  async #round() {
    for (const ws of this.connectionRegistry.getAllSocketConnections()) {
      if (ws.ghost) continue; // already probed by the reconnection manager
      if (ws.isAlive === false) {
        log.debug({ userId: ws.userId, roomId: ws.roomId }, "missed pong");
        const room = await this.roomManager.getRoomData(ws.roomId).catch(() => null);
        if (room?.phase === "PLAYING") {
          await this.reconnectionManager.onSocketLost(ws, "heartbeat");
        } else {
          ws.terminate();
        }
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }
}

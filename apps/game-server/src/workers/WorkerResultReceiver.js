import { BusKind } from "../bus/busSchema.js";
import { getLogger } from "@game-portal/observability";

const log = getLogger("match");

// main process side: takes what the workers publish and hands it to the dispatcher
export class WorkerResultReceiver {
  // matchEvents: MatchEventReporter (optional), publishes the finished match for analytics
  constructor(bus, dispatcher, roomManager, reconnectionManager, matchEvents = null) {
    this.bus = bus;
    this.reconnectionManager = reconnectionManager;
    this.dispatcher = dispatcher;
    this.roomManager = roomManager;
    this.matchEvents = matchEvents;
  }

  register() {
    this.bus.on(BusKind.ACTION_RESULT, (msg) => {
      this.dispatcher.sendTo(msg.userId, "ACTION_RESULT", {
        roomId: msg.roomId,
        ...msg.payload,
      });
    });

    this.bus.on(BusKind.ROOM_EVENTS, (msg) => {
      this.sendState(msg.roomId, msg.stateVersion, msg.payload.views, msg.payload.events);
    });

    this.bus.on(BusKind.MATCH_ENDED, (msg) => this.#matchEnded(msg));
    // WORKER_READY and HEARTBEAT are handled by the WorkerHealthMonitor
  }

  // one MATCH_STATE_UPDATE per player with their own filtered view
  // sequence is the room's stateVersion: clients drop anything older than what they have
  // extra: eg. { snapshot: true } when the client must replace its state
  sendState(roomId, stateVersion, views, events = [], extra = {}) {
    for (const [userId, gameState] of Object.entries(views)) {
      this.dispatcher.sendTo(userId, "MATCH_STATE_UPDATE", {
        matchId: roomId,
        sequence: stateVersion,
        gameState,
        events,
        ...extra,
        timestamp: Date.now(),
      });
    }
  }

  async #matchEnded(msg) {
    log.info({ roomId: msg.roomId, reason: msg.payload.reason }, "match ended");
    this.reconnectionManager?.forgetRoom(msg.roomId);
    const room = await this.roomManager.endMatch(msg.roomId);
    const endedAt = Date.now();
    this.dispatcher.broadcast(
      room.players.map((p) => p.playerId),
      "MATCH_ENDED",
      {
        matchId: msg.roomId,
        reason: msg.payload.reason,
        result: msg.payload.result,
        endedAt,
      },
    );
    this.matchEvents?.matchEnded(room, msg.payload.reason, msg.payload.result, endedAt);
  }
}

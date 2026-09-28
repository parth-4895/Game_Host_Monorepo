import { BusKind } from "../bus/busSchema.js";

// main process side: takes what the workers publish and hands it to the dispatcher
export class WorkerResultReceiver {
  constructor(bus, dispatcher, roomManager, reconnectionManager) {
    this.bus = bus;
    this.reconnectionManager = reconnectionManager;
    this.dispatcher = dispatcher;
    this.roomManager = roomManager;
    this.workers = new Map(); // workerId -> { lastSeen, rooms, rssMb } (health check comes later)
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

    this.bus.on(BusKind.WORKER_READY, (msg) => {
      // TODO: re-assign this worker's rooms (worker restart recovery)
      console.log(`[WorkerResultReceiver]: ${msg.payload.workerId} is ready`);
      this.#markSeen(msg.payload);
    });

    this.bus.on(BusKind.HEARTBEAT, (msg) => this.#markSeen(msg.payload));
  }

  // one MATCH_STATE_UPDATE per player with their own filtered view
  // sequence is the room's stateVersion: clients drop anything older than what they have
  sendState(roomId, stateVersion, views, events = []) {
    for (const [userId, gameState] of Object.entries(views)) {
      this.dispatcher.sendTo(userId, "MATCH_STATE_UPDATE", {
        matchId: roomId,
        sequence: stateVersion,
        gameState,
        events,
        timestamp: Date.now(),
      });
    }
  }

  async #matchEnded(msg) {
    this.reconnectionManager?.forgetRoom(msg.roomId);
    const room = await this.roomManager.endMatch(msg.roomId);
    this.dispatcher.broadcast(
      room.players.map((p) => p.playerId),
      "MATCH_ENDED",
      {
        matchId: msg.roomId,
        reason: msg.payload.reason,
        result: msg.payload.result,
        endedAt: Date.now(),
      },
    );
    // TODO: publish match.completed to redis streams for the api / analytics
  }

  #markSeen({ workerId, rooms, rssMb }) {
    this.workers.set(workerId, { lastSeen: Date.now(), rooms, rssMb });
  }
}

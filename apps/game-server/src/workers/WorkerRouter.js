import { BusKind } from "../bus/busSchema.js";
import { channels } from "../bus/channels.js";

// main process side of the bus: sends room work to the worker that owns the room
// (room.assignedWorkerId, V1 always worker-0)
export class WorkerRouter {
  constructor(bus, machineId) {
    this.bus = bus;
    this.machineId = machineId;
  }

  #channel(room) {
    return channels.workerIn(this.machineId, room.assignedWorkerId);
  }

  // -> { stateVersion, views, playerStatus } once the worker has the game running
  // restore: continue from the worker's saved snapshot (worker restart)
  assignRoom(room, { restore = false } = {}) {
    return this.bus.request(this.#channel(room), BusKind.ASSIGN_ROOM, {
      roomId: room.roomId,
      payload: {
        gameId: room.gameId,
        version: room.gameVersion ?? undefined,
        ...(room.releaseId?{releaseId:room.releaseId}:{}),
        playerIds: room.players.map((p) => p.playerId),
        settings: room.settings ?? {},
        restore,
      },
    });
  }

  // action = validated SEND_ACTION data { actionId, sequence, payload }
  forwardAction(room, userId, action) {
    return this.bus.publish(this.#channel(room), BusKind.ACTION, {
      roomId: room.roomId,
      userId,
      seq: action.sequence,
      payload: action,
    });
  }

  // status: "hard_ghost" | "reconnected" | "left"
  playerStatus(room, userId, status) {
    return this.bus.publish(this.#channel(room), BusKind.PLAYER_STATUS, {
      roomId: room.roomId,
      userId,
      payload: { status },
    });
  }

  // -> { stateVersion, view } of one player
  getSnapshot(room, userId) {
    return this.bus.request(this.#channel(room), BusKind.GET_SNAPSHOT, {
      roomId: room.roomId,
      userId,
    });
  }

  endRoom(room) {
    return this.bus.request(this.#channel(room), BusKind.END_ROOM, {
      roomId: room.roomId,
    });
  }
}

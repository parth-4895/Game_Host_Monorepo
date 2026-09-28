import { BusKind } from "../bus/busSchema.js";
import { WORKER_TIMINGS } from "./workerTimings.js";

// main process: watches the worker heartbeats and brings matches back after a worker restart
//
//   heartbeats stop (3s)  -> worker down: its players get LOADING, actions are refused
//   WORKER_READY          -> its running rooms are re-assigned with restore (worker snapshot),
//                            connection changes missed while it was down are sent again,
//                            players get LOADED + the full state
//   not back in 30s, no snapshot, or the room keeps crashing the worker
//                         -> the match ends with server_error
//
// pm2 restarts the worker process, this class only reacts to it
export class WorkerHealthMonitor {
  #timer = null;
  #workers = new Map(); // workerId -> { status: "up" | "down", lastSeen, downSince, rooms, rssMb }
  #restores = new Map(); // roomId -> restore count

  constructor({ bus, roomManager, dispatcher, workerRouter, resultReceiver, reconnectionManager, timings }) {
    this.bus = bus;
    this.roomManager = roomManager;
    this.dispatcher = dispatcher;
    this.workerRouter = workerRouter;
    this.resultReceiver = resultReceiver;
    this.reconnectionManager = reconnectionManager;
    this.timings = { ...WORKER_TIMINGS, ...timings };
  }

  register() {
    this.bus.on(BusKind.HEARTBEAT, (msg) => this.#seen(msg.payload));
    this.bus.on(BusKind.WORKER_READY, (msg) => this.#workerReady(msg.payload.workerId));
  }

  start() {
    this.#timer = setInterval(() => {
      this.#check().catch((err) => console.error("[WorkerHealthMonitor]: check failed", err.message));
    }, this.timings.CHECK_INTERVAL_MS);
  }

  stop() {
    clearInterval(this.#timer);
  }

  // a worker never heard of yet counts as available (main may start before the first heartbeat)
  isAvailable(workerId) {
    return this.#workers.get(workerId)?.status !== "down";
  }

  getWorkers() {
    return Object.fromEntries(this.#workers);
  }

  #seen({ workerId, rooms, rssMb }) {
    const worker = this.#workers.get(workerId) ?? { status: "up" };
    // a down worker only comes back through WORKER_READY (its rooms must be restored first)
    this.#workers.set(workerId, { ...worker, lastSeen: Date.now(), rooms, rssMb });
  }

  async #workerReady(workerId) {
    const previous = this.#workers.get(workerId);
    this.#workers.set(workerId, { status: "up", lastSeen: Date.now(), rooms: 0 });
    console.log(`[WorkerHealthMonitor]: ${workerId} is ready${previous?.status === "down" ? " again" : ""}`);

    // a fast pm2 restart can come back before it was ever marked down, restore anyway
    for (const room of await this.#runningRooms(workerId)) {
      await this.#restoreRoom(room).catch((err) =>
        console.error(`[WorkerHealthMonitor]: restore of ${room.roomId} failed`, err.message),
      );
    }
  }

  async #check() {
    const now = Date.now();
    for (const [workerId, worker] of this.#workers) {
      if (worker.status === "up" && now - worker.lastSeen > this.timings.DOWN_AFTER_MS) {
        await this.#markDown(workerId);
      } else if (worker.status === "down" && now - worker.downSince > this.timings.RECOVERY_TIMEOUT_MS) {
        console.error(`[WorkerHealthMonitor]: ${workerId} did not come back, ending its matches`);
        for (const room of await this.#runningRooms(workerId)) {
          await this.#failRoom(room, "worker did not come back");
        }
        worker.downSince = now; // matches already ended, keep waiting quietly
      }
    }
  }

  async #markDown(workerId) {
    const worker = this.#workers.get(workerId);
    worker.status = "down";
    worker.downSince = Date.now();
    console.error(`[WorkerHealthMonitor]: ${workerId} missed its heartbeats, marked down`);
    for (const room of await this.#runningRooms(workerId)) {
      this.dispatcher.broadcast(this.#playerIds(room), "LOADING", {
        matchId: room.roomId,
        reason: "game_server_recovering",
        timestamp: Date.now(),
      });
    }
  }

  async #restoreRoom(room) {
    const count = (this.#restores.get(room.roomId) ?? 0) + 1;
    this.#restores.set(room.roomId, count);
    if (count > this.timings.MAX_ROOM_RESTORES) {
      return this.#failRoom(room, `restored ${count - 1} times already`);
    }

    let restored;
    try {
      restored = await this.workerRouter.assignRoom(room, { restore: true });
    } catch (err) {
      return this.#failRoom(room, err.message);
    }

    // connection changes sent while the worker was down were lost: send the difference
    for (const player of room.players) {
      const wanted = player.connectionStatus === "soft_ghost" ? "connected" : player.connectionStatus;
      if (restored.playerStatus?.[player.playerId] !== wanted) {
        const status = wanted === "connected" ? "reconnected" : wanted;
        await this.workerRouter
          .playerStatus(room, player.playerId, status)
          .catch((err) => console.error("[WorkerHealthMonitor]: status resend failed", err.message));
      }
    }

    this.dispatcher.broadcast(this.#playerIds(room), "LOADED", {
      matchId: room.roomId,
      timestamp: Date.now(),
    });
    // snapshot state: clients replace theirs (the version may be older than what they saw)
    this.resultReceiver.sendState(room.roomId, restored.stateVersion, restored.views, [], {
      snapshot: true,
    });
    console.log(`[WorkerHealthMonitor]: room ${room.roomId} restored at v${restored.stateVersion}`);
  }

  async #failRoom(room, reason) {
    console.error(`[WorkerHealthMonitor]: ending room ${room.roomId} - ${reason}`);
    this.#restores.delete(room.roomId);
    this.reconnectionManager?.forgetRoom(room.roomId);
    this.workerRouter.endRoom(room).catch(() => {});
    await this.roomManager.endMatch(room.roomId);
    this.dispatcher.broadcast(this.#playerIds(room), "MATCH_ENDED", {
      matchId: room.roomId,
      reason: "server_error",
      result: null,
      endedAt: Date.now(),
    });
  }

  async #runningRooms(workerId) {
    const rooms = await this.roomManager.listRooms();
    return rooms.filter((room) => room.phase === "PLAYING" && room.assignedWorkerId === workerId);
  }

  #playerIds(room) {
    return room.players.map((p) => p.playerId);
  }
}

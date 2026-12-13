import { BusKind } from "../bus/busSchema.js";
import { WORKER_TIMINGS } from "./workerTimings.js";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("worker-health");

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
  #workers = new Map(); // workerId -> { status, lastSeen, rooms, rssMb, sandboxContexts, sandboxMaxContexts, ... }
  #restores = new Map(); // roomId -> restore count

  // matchEvents: MatchEventReporter (optional), a failed match is published as abandoned
  constructor({ bus, roomManager, dispatcher, workerRouter, resultReceiver, reconnectionManager, timings, matchEvents = null }) {
    this.bus = bus;
    this.roomManager = roomManager;
    this.dispatcher = dispatcher;
    this.workerRouter = workerRouter;
    this.resultReceiver = resultReceiver;
    this.reconnectionManager = reconnectionManager;
    this.matchEvents = matchEvents;
    this.timings = { ...WORKER_TIMINGS, ...timings };
  }

  register() {
    this.bus.on(BusKind.HEARTBEAT, (msg) => this.#seen(msg.payload));
    this.bus.on(BusKind.WORKER_READY, (msg) => this.#workerReady(msg.payload.workerId));
  }

  start() {
    this.#timer = setInterval(() => {
      this.#check().catch((err) => log.fail(err, "health check failed"));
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

  #seen({ workerId, rooms, rssMb, sandboxContexts = 0, sandboxMaxContexts = 0 }) {
    const worker = this.#workers.get(workerId) ?? { status: "up" };
    // a down worker only comes back through WORKER_READY (its rooms must be restored first)
    this.#workers.set(workerId, { ...worker, lastSeen: Date.now(), rooms, rssMb, sandboxContexts, sandboxMaxContexts });
  }

  async #workerReady(workerId) {
    const previous = this.#workers.get(workerId);
    this.#workers.set(workerId, { status: "up", lastSeen: Date.now(), rooms: 0 });
    log.info({ workerId, wasDown: previous?.status === "down" }, "worker ready");

    // a fast pm2 restart can come back before it was ever marked down, restore anyway
    for (const room of await this.#runningRooms(workerId)) {
      await this.#restoreRoom(room).catch((err) => log.fail(err, "restore failed", { roomId: room.roomId, workerId }));
    }
  }

  async #check() {
    const now = Date.now();
    for (const [workerId, worker] of this.#workers) {
      if (worker.status === "up" && now - worker.lastSeen > this.timings.DOWN_AFTER_MS) {
        await this.#markDown(workerId);
      } else if (worker.status === "down" && now - worker.downSince > this.timings.RECOVERY_TIMEOUT_MS) {
        log.fail(new AppError(Errors.WORKER_NOT_BACK, { workerId, downForMs: now - worker.downSince }), "worker did not come back");
        for (const room of await this.#runningRooms(workerId)) {
          await this.#failRoom(room, new AppError(Errors.WORKER_NOT_BACK, { workerId, roomId: room.roomId }));
        }
        worker.downSince = now; // matches already ended, keep waiting quietly
      }
    }
  }

  async #markDown(workerId) {
    const worker = this.#workers.get(workerId);
    worker.status = "down";
    worker.downSince = Date.now();
    log.fail(new AppError(Errors.WORKER_DOWN, { workerId, lastSeen: worker.lastSeen }), "worker marked down");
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
      return this.#failRoom(room, new AppError(Errors.ROOM_RESTORE_LIMIT, { roomId: room.roomId, restores: count - 1 }));
    }

    let restored;
    try {
      restored = await this.workerRouter.assignRoom(room, { restore: true });
    } catch (err) {
      return this.#failRoom(room, toAppError(err));
    }

    // connection changes sent while the worker was down were lost: send the difference
    for (const player of room.players) {
      const wanted = player.connectionStatus === "soft_ghost" ? "connected" : player.connectionStatus;
      if (restored.playerStatus?.[player.playerId] !== wanted) {
        const status = wanted === "connected" ? "reconnected" : wanted;
        await this.workerRouter
          .playerStatus(room, player.playerId, status)
          .catch((err) => log.fail(err, "status resend failed", { roomId: room.roomId, userId: player.playerId }));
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
    log.info({ roomId: room.roomId, stateVersion: restored.stateVersion }, "room restored");
  }

  // error: the AppError that made the room unrecoverable (logged, players get server_error)
  async #failRoom(room, error) {
    log.fail(error, "ending the match, cannot recover it", { roomId: room.roomId });
    this.#restores.delete(room.roomId);
    this.reconnectionManager?.forgetRoom(room.roomId);
    this.workerRouter.endRoom(room).catch(() => {});
    const ended = await this.roomManager.endMatch(room.roomId);
    const endedAt = Date.now();
    this.dispatcher.broadcast(this.#playerIds(room), "MATCH_ENDED", {
      matchId: room.roomId,
      reason: "server_error",
      result: null,
      endedAt,
    });
    this.matchEvents?.matchEnded(ended ?? room, "server_error", null, endedAt);
  }

  async #runningRooms(workerId) {
    const rooms = await this.roomManager.listRooms();
    return rooms.filter((room) => room.phase === "PLAYING" && room.assignedWorkerId === workerId);
  }

  #playerIds(room) {
    return room.players.map((p) => p.playerId);
  }
}

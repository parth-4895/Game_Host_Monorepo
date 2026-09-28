import { ActionPayload, AssignRoomPayload, BusKind, PlayerStatusPayload } from "../bus/busSchema.js";
import { RoomRuntime } from "./RoomRuntime.js";

const DEFAULT_HEARTBEAT_MS = 1000;
const DEFAULT_TICK_SNAPSHOT_MS = 1000; // tick games are saved at most once a second

// one game worker process: hosts the game instances of many rooms
// the main process only talks to it through the bus
//
// all messages produced by one action (or tick) are handed to redis in the same
// synchronous block, so nothing else can publish in between and they stay in order
//
// every change of a room is also saved as a snapshot in redis (snapshotRepo), so a
// restarted worker can continue the match; the snapshot is only removed when the match
// really ends, never on a shutdown
export class GameWorker {
  #heartbeatTimer = null;

  constructor({
    bus,
    workerId,
    mainChannel,
    gameLoader,
    snapshotRepo = null,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    tickSnapshotMs = DEFAULT_TICK_SNAPSHOT_MS,
  }) {
    this.bus = bus;
    this.workerId = workerId;
    this.mainChannel = mainChannel;
    this.gameLoader = gameLoader;
    this.snapshotRepo = snapshotRepo;
    this.heartbeatMs = heartbeatMs;
    this.tickSnapshotMs = tickSnapshotMs;
    this.rooms = new Map(); // roomId -> RoomRuntime
  }

  async start() {
    this.bus.on(BusKind.ASSIGN_ROOM, (msg) => this.#assignRoom(msg));
    this.bus.on(BusKind.ACTION, (msg) => this.#handleAction(msg));
    this.bus.on(BusKind.PLAYER_STATUS, (msg) => this.#playerStatus(msg));
    this.bus.on(BusKind.GET_SNAPSHOT, (msg) => this.#snapshot(msg));
    this.bus.on(BusKind.END_ROOM, (msg) => this.#dropRoom(msg.roomId));
    await this.bus.start();

    // main re-assigns this worker's rooms when it sees WORKER_READY (restart recovery)
    await this.bus.publish(this.mainChannel, BusKind.WORKER_READY, {
      payload: { workerId: this.workerId },
    });

    this.#heartbeatTimer = setInterval(() => this.#sendHeartbeat(), this.heartbeatMs);
    console.log(`[GameWorker]: ${this.workerId} ready`);
  }

  // snapshots are kept: the restarted worker continues these matches
  async stop() {
    clearInterval(this.#heartbeatTimer);
    for (const roomId of this.rooms.keys()) this.#removeRoom(roomId);
    await this.bus.stop();
  }

  // request from main -> ACK payload { stateVersion, views, playerStatus }
  // idempotent: a retried ASSIGN_ROOM returns the already running game
  // restore: continue from the snapshot saved before the worker went down
  async #assignRoom(msg) {
    const { gameId, version, playerIds, settings, restore } = AssignRoomPayload.parse(msg.payload);
    let runtime = this.rooms.get(msg.roomId);

    if (!runtime) {
      let snapshot = null;
      if (restore) {
        const raw = await this.snapshotRepo?.getGameState(msg.roomId);
        if (!raw) {
          throw new Error(`no snapshot to restore room ${msg.roomId}`);
        }
        snapshot = JSON.parse(raw);
      }
      const game = await this.gameLoader.get(gameId, snapshot?.version ?? version);
      runtime = new RoomRuntime({ roomId: msg.roomId, game, playerIds, settings, snapshot });
      this.rooms.set(msg.roomId, runtime);
      this.#saveSnapshot(runtime);
      if (game.manifest.executionModel === "sync_tick") {
        this.#startTicking(runtime);
      }
      console.log(
        `[GameWorker]: room ${msg.roomId} ${restore ? `restored at v${runtime.stateVersion}` : "started"} ${gameId}@${game.version}`,
      );
    }
    return {
      stateVersion: runtime.stateVersion,
      views: runtime.views(),
      playerStatus: runtime.playerStatus,
    };
  }

  async #handleAction(msg) {
    const action = ActionPayload.parse(msg.payload);
    const { roomId, userId } = msg;
    const runtime = this.rooms.get(roomId);

    if (!runtime) {
      await this.#publishResult(roomId, userId, action, {
        accepted: false,
        sequence: action.sequence,
        errorCode: "ROOM_NOT_FOUND",
        reason: "the match is not running",
      });
      return;
    }

    let result;
    try {
      result = runtime.applyAction(userId, action);
    } catch (err) {
      console.error(`[GameWorker]: game error in room ${roomId}`, err);
      await Promise.all([
        this.#publishResult(roomId, userId, action, {
          accepted: false,
          sequence: action.sequence,
          errorCode: "GAME_ERROR",
          reason: "the game failed to process the action",
        }),
        this.#endMatch(runtime, "server_error", null),
      ]);
      return;
    }

    const { stateVersion, views, events, win, ...ack } = result;
    this.#saveSnapshot(runtime); // also keeps rejected sequence numbers
    const published = [this.#publishResult(roomId, userId, action, ack)];
    if (result.accepted) {
      published.push(this.#publishState(roomId, stateVersion, views, events));
      if (win.ended) published.push(this.#endMatch(runtime, "completed", win.result));
    }
    await Promise.all(published);
  }

  // hard ghost / reconnected / left: the game may change its state (eg. forfeit on left)
  async #playerStatus(msg) {
    const { status } = PlayerStatusPayload.parse(msg.payload);
    const runtime = this.rooms.get(msg.roomId);
    if (!runtime) return;

    let outcome;
    try {
      outcome = runtime.connectionChange(msg.userId, status);
    } catch (err) {
      console.error(`[GameWorker]: game error in room ${msg.roomId}`, err);
      await this.#endMatch(runtime, "server_error", null);
      return;
    }
    this.#saveSnapshot(runtime);
    if (!outcome) return;

    const published = [this.#publishState(msg.roomId, outcome.stateVersion, outcome.views, outcome.events)];
    if (outcome.win.ended) {
      published.push(this.#endMatch(runtime, status === "left" ? "forfeit" : "completed", outcome.win.result));
    }
    await Promise.all(published);
  }

  // request from main -> { stateVersion, view } of one player
  async #snapshot(msg) {
    const runtime = this.rooms.get(msg.roomId);
    if (!runtime) {
      throw new Error(`room ${msg.roomId} is not running on ${this.workerId}`);
    }
    return runtime.snapshot(msg.userId);
  }

  #startTicking(runtime) {
    const { tickRateHz, tickBudgetMs } = runtime.game.manifest.tickConfig;
    runtime.lastTickAt = Date.now();
    runtime.tickTimer = setInterval(() => {
      const startedAt = performance.now();
      let outcome;
      try {
        outcome = runtime.tick();
      } catch (err) {
        console.error(`[GameWorker]: tick error in room ${runtime.roomId}`, err);
        this.#endMatch(runtime, "server_error", null).catch((e) => console.error(e));
        return;
      }
      const tookMs = performance.now() - startedAt;
      if (Date.now() - runtime.lastSnapshotAt >= this.tickSnapshotMs) {
        this.#saveSnapshot(runtime);
      }
      if (tookMs > tickBudgetMs) {
        console.warn(
          `[GameWorker]: room ${runtime.roomId} tick took ${tookMs.toFixed(1)}ms, budget ${tickBudgetMs}ms`,
        );
      }

      const published = [
        this.#publishState(runtime.roomId, outcome.stateVersion, outcome.views, outcome.events),
      ];
      if (outcome.win.ended) published.push(this.#endMatch(runtime, "completed", outcome.win.result));
      Promise.all(published).catch((e) => console.error("[GameWorker]: tick publish failed", e));
    }, 1000 / tickRateHz);
  }

  #publishResult(roomId, userId, action, ack) {
    return this.bus.publish(this.mainChannel, BusKind.ACTION_RESULT, {
      roomId,
      userId,
      seq: action.sequence,
      payload: { ...ack, actionId: action.actionId },
    });
  }

  #publishState(roomId, stateVersion, views, events) {
    return this.bus.publish(this.mainChannel, BusKind.ROOM_EVENTS, {
      roomId,
      stateVersion,
      payload: { views, events },
    });
  }

  // reason: "completed" | "forfeit" | "server_error" (MATCH_ENDED reasons of the shared schema)
  #endMatch(runtime, reason, result) {
    this.#dropRoom(runtime.roomId);
    return this.bus.publish(this.mainChannel, BusKind.MATCH_ENDED, {
      roomId: runtime.roomId,
      stateVersion: runtime.stateVersion,
      payload: { reason, result },
    });
  }

  // not awaited: the write goes out before the messages of the same change are published
  #saveSnapshot(runtime) {
    if (!this.snapshotRepo) return;
    runtime.lastSnapshotAt = Date.now();
    this.snapshotRepo
      .saveGameState(runtime.roomId, JSON.stringify(runtime.toSnapshot()))
      .catch((err) => console.error(`[GameWorker]: snapshot of ${runtime.roomId} failed`, err.message));
  }

  // only from this process (shutdown), the snapshot stays for the restarted worker
  #removeRoom(roomId) {
    const runtime = this.rooms.get(roomId);
    if (runtime?.tickTimer) clearInterval(runtime.tickTimer);
    this.rooms.delete(roomId);
    return {};
  }

  // the match is over for good: nothing left to restore
  #dropRoom(roomId) {
    this.#removeRoom(roomId);
    this.snapshotRepo
      ?.clearGameState(roomId)
      .catch((err) => console.error(`[GameWorker]: removing snapshot of ${roomId} failed`, err.message));
    return {};
  }

  // main marks the worker down after missing heartbeats, pm2 is the one restarting it
  #sendHeartbeat() {
    this.bus
      .publish(this.mainChannel, BusKind.HEARTBEAT, {
        payload: {
          workerId: this.workerId,
          rooms: this.rooms.size,
          rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
        },
      })
      .catch((err) => console.error("[GameWorker]: heartbeat failed", err.message));
  }
}

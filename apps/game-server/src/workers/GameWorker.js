import { ActionPayload, AssignRoomPayload, BusKind, PlayerStatusPayload } from "../bus/busSchema.js";
import { RoomRuntime } from "./RoomRuntime.js";

const DEFAULT_HEARTBEAT_MS = 1000;

// one game worker process: hosts the game instances of many rooms
// the main process only talks to it through the bus
//
// all messages produced by one action (or tick) are handed to redis in the same
// synchronous block, so nothing else can publish in between and they stay in order
export class GameWorker {
  #heartbeatTimer = null;

  constructor({ bus, workerId, mainChannel, gameLoader, heartbeatMs = DEFAULT_HEARTBEAT_MS }) {
    this.bus = bus;
    this.workerId = workerId;
    this.mainChannel = mainChannel;
    this.gameLoader = gameLoader;
    this.heartbeatMs = heartbeatMs;
    this.rooms = new Map(); // roomId -> RoomRuntime
  }

  async start() {
    this.bus.on(BusKind.ASSIGN_ROOM, (msg) => this.#assignRoom(msg));
    this.bus.on(BusKind.ACTION, (msg) => this.#handleAction(msg));
    this.bus.on(BusKind.PLAYER_STATUS, (msg) => this.#playerStatus(msg));
    this.bus.on(BusKind.GET_SNAPSHOT, (msg) => this.#snapshot(msg));
    this.bus.on(BusKind.END_ROOM, (msg) => this.#removeRoom(msg.roomId));
    await this.bus.start();

    // main re-assigns this worker's rooms when it sees WORKER_READY (restart recovery)
    await this.bus.publish(this.mainChannel, BusKind.WORKER_READY, {
      payload: { workerId: this.workerId },
    });

    this.#heartbeatTimer = setInterval(() => this.#sendHeartbeat(), this.heartbeatMs);
    console.log(`[GameWorker]: ${this.workerId} ready`);
  }

  async stop() {
    clearInterval(this.#heartbeatTimer);
    for (const roomId of this.rooms.keys()) this.#removeRoom(roomId);
    await this.bus.stop();
  }

  // request from main -> ACK payload { stateVersion, views }
  // idempotent: a retried ASSIGN_ROOM returns the already running game
  async #assignRoom(msg) {
    const { gameId, version, playerIds, settings } = AssignRoomPayload.parse(msg.payload);
    let runtime = this.rooms.get(msg.roomId);

    if (!runtime) {
      const game = await this.gameLoader.get(gameId, version);
      runtime = new RoomRuntime({ roomId: msg.roomId, game, playerIds, settings });
      this.rooms.set(msg.roomId, runtime);
      if (game.manifest.executionModel === "sync_tick") {
        this.#startTicking(runtime);
      }
      console.log(`[GameWorker]: room ${msg.roomId} started ${gameId}@${game.version}`);
    }
    return { stateVersion: runtime.stateVersion, views: runtime.views() };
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
    this.#removeRoom(runtime.roomId);
    return this.bus.publish(this.mainChannel, BusKind.MATCH_ENDED, {
      roomId: runtime.roomId,
      stateVersion: runtime.stateVersion,
      payload: { reason, result },
    });
  }

  #removeRoom(roomId) {
    const runtime = this.rooms.get(roomId);
    if (runtime?.tickTimer) clearInterval(runtime.tickTimer);
    this.rooms.delete(roomId);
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

import { ActionPayload, AssignRoomPayload, BusKind, PlayerStatusPayload } from "../bus/busSchema.js";
import { RoomRuntime } from "./RoomRuntime.js";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("worker");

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
    onMatchFinished = null,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    tickSnapshotMs = DEFAULT_TICK_SNAPSHOT_MS,
  }) {
    this.bus = bus;
    this.workerId = workerId;
    this.mainChannel = mainChannel;
    this.gameLoader = gameLoader;
    this.snapshotRepo = snapshotRepo;
    this.onMatchFinished = onMatchFinished; // (event) => Promise | void, see #endMatch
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
    log.info({ workerId: this.workerId }, "worker ready");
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
    const { gameId, version, releaseId, playerIds, settings, restore } = AssignRoomPayload.parse(msg.payload);
    let runtime = this.rooms.get(msg.roomId);

    if (!runtime) {
      let snapshot = null;
      if (restore) {
        const raw = await this.snapshotRepo?.getGameState(msg.roomId);
        if (!raw) {
          throw new AppError(Errors.NO_SNAPSHOT_TO_RESTORE, { roomId: msg.roomId });
        }
        snapshot = JSON.parse(raw);
      }
      const game = await this.gameLoader.get(gameId, snapshot?.version ?? version, snapshot?.releaseId ?? releaseId);
      try {
        if (!["sync_state", "sync_tick"].includes(game.manifest.executionModel)) {
          throw new AppError(Errors.GAME_NOT_REALTIME, { gameId });
        }
        runtime = new RoomRuntime({ roomId: msg.roomId, game, playerIds, settings, snapshot });
        // Fail before installing a room if even its initial views cannot be produced.
        runtime.views();
      } catch (err) {
        game.dispose?.();
        throw err;
      }
      this.rooms.set(msg.roomId, runtime);
      this.#saveSnapshot(runtime);
      if (game.manifest.executionModel === "sync_tick") {
        this.#startTicking(runtime);
      }
      this.#scheduleTurn(runtime);
      log.info(
        { roomId: msg.roomId, gameId, version: game.version, restored: Boolean(restore), stateVersion: runtime.stateVersion },
        restore ? "room restored" : "room started",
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
        errorCode: Errors.MATCH_NOT_RUNNING.code,
      });
      return;
    }

    let result;
    try {
      await this.gameLoader.assertRelease?.(runtime.game.releaseId);
      result = runtime.applyAction(userId, action);
    } catch (err) {
      log.fail(new AppError(Errors.GAME_ERROR, { roomId, userId, sequence: action.sequence, hook: "applyAction" }, err), "game error");
      await Promise.all([
        this.#publishResult(roomId, userId, action, {
          accepted: false,
          sequence: action.sequence,
          errorCode: Errors.GAME_ERROR.code,
        }),
        this.#endMatch(runtime, "server_error", null),
      ]);
      return;
    }

    const { stateVersion, views, events, win, detail, ...ack } = result;
    if (result.accepted) {
      log.debug({ roomId, userId, sequence: action.sequence, stateVersion }, "action applied");
    } else {
      log.debug({ roomId, userId, sequence: action.sequence, errorCode: ack.errorCode, reason: ack.reason, detail }, "action rejected");
    }
    this.#saveSnapshot(runtime); // also keeps rejected sequence numbers
    const published = [this.#publishResult(roomId, userId, action, ack)];
    if (result.accepted) {
      published.push(this.#publishState(roomId, stateVersion, views, events));
      if (win.ended) published.push(this.#endMatch(runtime, "completed", win.result));
      else this.#scheduleTurn(runtime);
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
      await this.gameLoader.assertRelease?.(runtime.game.releaseId);
      outcome = runtime.connectionChange(msg.userId, status);
    } catch (err) {
      log.fail(new AppError(Errors.GAME_ERROR, { roomId: msg.roomId, hook: "onPlayerConnectionChange" }, err), "game error");
      await this.#endMatch(runtime, "server_error", null);
      return;
    }
    log.debug({ roomId: msg.roomId, userId: msg.userId, status, changedState: Boolean(outcome) }, "player status");
    this.#saveSnapshot(runtime);
    if (!outcome) return;

    const published = [this.#publishState(msg.roomId, outcome.stateVersion, outcome.views, outcome.events)];
    if (outcome.win.ended) {
      published.push(this.#endMatch(runtime, status === "left" ? "forfeit" : "completed", outcome.win.result));
    } else {
      this.#scheduleTurn(runtime);
    }
    await Promise.all(published);
  }

  // the turn clock (turn/TurnTimer.js): one timer per room for the player on turn
  #scheduleTurn(runtime) {
    clearTimeout(runtime.turnTimer);
    const turn = runtime.turn;
    if (!turn) return;
    const dueIn = Math.max(0, turn.startedAt + runtime.turnClock.ms - Date.now());
    runtime.turnTimer = setTimeout(() => {
      this.#turnTimedOut(runtime, turn).catch((err) => log.fail(err, "turn timeout failed", { roomId: runtime.roomId }));
    }, dueIn);
  }

  async #turnTimedOut(runtime, turn) {
    // the room ended, or someone moved since this clock started
    if (this.rooms.get(runtime.roomId) !== runtime || runtime.turn !== turn) return;
    let outcome;
    try {
      await this.gameLoader.assertRelease?.(runtime.game.releaseId);
      outcome = runtime.turnTimeout();
    } catch (err) {
      log.fail(new AppError(Errors.GAME_ERROR, { roomId: runtime.roomId, hook: "onTurnTimeout" }, err), "game error");
      await this.#endMatch(runtime, "server_error", null);
      return;
    }
    log.debug({ roomId: runtime.roomId, playerId: turn.playerId, action: outcome?.action ?? "none" }, "turn timed out");
    this.#saveSnapshot(runtime);
    if (!outcome) {
      this.#scheduleTurn(runtime);
      return;
    }
    const published = [this.#publishState(runtime.roomId, outcome.stateVersion, outcome.views, outcome.events)];
    if (outcome.win.ended) {
      published.push(this.#endMatch(runtime, outcome.action === "forfeit" ? "forfeit" : "completed", outcome.win.result));
    } else {
      this.#scheduleTurn(runtime);
    }
    await Promise.all(published);
  }

  // request from main -> { stateVersion, view } of one player
  async #snapshot(msg) {
    const runtime = this.rooms.get(msg.roomId);
    if (!runtime) {
      throw new AppError(Errors.ROOM_NOT_ON_WORKER, { roomId: msg.roomId, workerId: this.workerId });
    }
    try { await this.gameLoader.assertRelease?.(runtime.game.releaseId); return runtime.snapshot(msg.userId); }
    catch (err) {
      await this.#endMatch(runtime, "server_error", null);
      throw err;
    }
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
        log.fail(new AppError(Errors.GAME_ERROR, { roomId: runtime.roomId, hook: "onTick" }, err), "game error");
        this.#endMatch(runtime, "server_error", null).catch((e) => log.fail(e, "ending the match failed"));
        return;
      }
      const tookMs = performance.now() - startedAt;
      if (Date.now() - runtime.lastSnapshotAt >= this.tickSnapshotMs) {
        this.#saveSnapshot(runtime);
      }
      if (tookMs > tickBudgetMs) {
        log.fail(
          new AppError(Errors.TICK_BUDGET_EXCEEDED, { roomId: runtime.roomId, tookMs: Number(tookMs.toFixed(1)), budgetMs: tickBudgetMs }),
          "tick over budget",
          {},
          "warn",
        );
      }

      const published = [
        this.#publishState(runtime.roomId, outcome.stateVersion, outcome.views, outcome.events),
      ];
      if (outcome.win.ended) published.push(this.#endMatch(runtime, "completed", outcome.win.result));
      Promise.all(published).catch((e) => log.fail(e, "tick publish failed", { roomId: runtime.roomId }));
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
    log.info({ roomId: runtime.roomId, reason, stateVersion: runtime.stateVersion }, "match ended");
    this.#reportFinished(runtime, reason, result);
    this.#dropRoom(runtime.roomId);
    return this.bus.publish(this.mainChannel, BusKind.MATCH_ENDED, {
      roomId: runtime.roomId,
      stateVersion: runtime.stateVersion,
      payload: { reason, result },
    });
  }

  // the finished match and its final state go to whoever stores them (workerMain: the game.finished
  // stream). Never throws and is never awaited: gameplay does not depend on it.
  #reportFinished(runtime, reason, result) {
    if (!this.onMatchFinished) return;
    try {
      Promise.resolve(
        this.onMatchFinished({
          matchId: runtime.roomId,
          gameId: runtime.game.gameId,
          version: runtime.game.version,
          ...(runtime.game.releaseId?{releaseId:runtime.game.releaseId}:{}),
          playerIds: runtime.playerIds,
          reason,
          result,
          finalState: runtime.state,
          endedAt: Date.now(),
        }),
      ).catch((err) => log.warn({ roomId: runtime.roomId, err: err?.message }, "match finished report failed"));
    } catch (err) {
      log.warn({ roomId: runtime.roomId, err: err?.message }, "match finished report failed");
    }
  }

  // not awaited: the write goes out before the messages of the same change are published
  #saveSnapshot(runtime) {
    if (!this.snapshotRepo) return;
    runtime.lastSnapshotAt = Date.now();
    this.snapshotRepo
      .saveGameState(runtime.roomId, JSON.stringify(runtime.toSnapshot()))
      .catch((err) =>
        log.fail(new AppError(Errors.SNAPSHOT_WRITE_FAILED, { roomId: runtime.roomId }, err), "snapshot failed", {}, "warn"),
      );
  }

  // only from this process (shutdown), the snapshot stays for the restarted worker
  #removeRoom(roomId) {
    const runtime = this.rooms.get(roomId);
    if (runtime?.tickTimer) clearInterval(runtime.tickTimer);
    if (runtime?.turnTimer) clearTimeout(runtime.turnTimer);
    runtime?.game.dispose?.();
    this.rooms.delete(roomId);
    return {};
  }

  // the match is over for good: nothing left to restore
  #dropRoom(roomId) {
    this.#removeRoom(roomId);
    this.snapshotRepo
      ?.clearGameState(roomId)
      .catch((err) => log.fail(err, "removing snapshot failed", { roomId }, "warn"));
    return {};
  }

  // main marks the worker down after missing heartbeats, pm2 is the one restarting it
  #sendHeartbeat() {
    const sandbox = this.gameLoader.sandboxUsage?.() ?? { active: 0, maxContexts: 0 };
    this.bus
      .publish(this.mainChannel, BusKind.HEARTBEAT, {
        payload: {
          workerId: this.workerId,
          rooms: this.rooms.size,
          rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
          sandboxContexts: sandbox.active,
          sandboxMaxContexts: sandbox.maxContexts,
        },
      })
      .catch((err) => log.fail(new AppError(Errors.HEARTBEAT_FAILED, { workerId: this.workerId }, err), "heartbeat failed", {}, "warn"));
  }
}

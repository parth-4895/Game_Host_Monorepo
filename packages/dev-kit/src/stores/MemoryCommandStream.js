import crypto from "node:crypto";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { RESULT_TTL_SEC } from "@game-portal/data/redis/gameCommandStreams.js";
import { TtlMap, jsonCopy } from "@game-portal/data/memory/ttlMap.js";

/**
 * In-memory equivalent of GameServerCommandClient + StreamCommandConsumer.
 * Keeps idempotent requestId caching (120s TTL), machine routing for existing
 * rooms, and async worker routing without requiring Redis.
 */
export class MemoryCommandStream {
  #results;
  #machines = new Map(); // machineId -> { execute(cmd) }
  #asyncHandler = null;
  #roomStore = null;

  constructor({ roomStore = null, resultTtlSec = RESULT_TTL_SEC, now = () => Date.now() } = {}) {
    this.#roomStore = roomStore;
    this.#results = new TtlMap({ now });
    this.resultTtlSec = resultTtlSec;
  }

  setRoomStore(roomStore) {
    this.#roomStore = roomStore;
  }

  registerMachine(machineId, commandExecutor) {
    this.#machines.set(machineId, commandExecutor);
    return () => this.#machines.delete(machineId);
  }

  registerAsyncHandler(asyncCommandHandler) {
    this.#asyncHandler = asyncCommandHandler;
    return () => {
      this.#asyncHandler = null;
    };
  }

  start() {}

  async stop() {
    this.#machines.clear();
    this.#asyncHandler = null;
  }

  async getResult(requestId, userId) {
    const entry = this.#results.get(requestId);
    if (!entry) return null;
    return entry.userId === userId ? entry : null;
  }

  async send({ command, userId, roomId = null, payload = {}, requestId = crypto.randomUUID() }) {
    const existing = await this.getResult(requestId, userId);
    if (existing) return existing;

    let outcome;
    try {
      if (command.startsWith("ASYNC_")) {
        if (!this.#asyncHandler) {
          throw new AppError(Errors.COMMAND_FAILED, { command, reason: "No local async worker registered" });
        }
        const data = await this.#asyncHandler.run({ command, userId, payload });
        outcome = { ok: true, data };
      } else {
        const executor = await this.#resolveMachineExecutor(command, roomId);
        const res = await executor.execute({ requestId, command, userId, roomId, payload });
        outcome = res.ok
          ? { ok: true, data: res.data }
          : { ok: false, error: res.error ?? { code: res.code ?? Errors.COMMAND_FAILED.code } };
      }
    } catch (err) {
      const error = toAppError(err, Errors.COMMAND_FAILED, { command });
      outcome = {
        ok: false,
        error: {
          code: error.code,
          ...(error.code === Errors.INVALID_ACTION.code && error.details?.reason ? { reason: error.details.reason } : {}),
        },
      };
    }

    const result = jsonCopy({
      status: "done",
      requestId,
      command,
      userId,
      ...outcome,
    });
    this.#results.set(requestId, result, this.resultTtlSec);
    return result;
  }

  async #resolveMachineExecutor(command, roomId) {
    if (command === "CREATE_ROOM") {
      const first = this.#machines.values().next().value;
      if (!first) {
        throw new AppError(Errors.COMMAND_FAILED, { command, reason: "No local game-server registered" });
      }
      return first;
    }
    if (!this.#roomStore) {
      const first = this.#machines.values().next().value;
      if (!first) throw new AppError(Errors.ROOM_NOT_FOUND, { roomId, command });
      return first;
    }
    let room;
    try {
      room = await this.#roomStore.getRoom(roomId);
    } catch {
      room = null;
    }
    if (!room || room.phase === "CLOSED") {
      throw new AppError(Errors.ROOM_NOT_FOUND, { roomId, command });
    }
    const executor = this.#machines.get(room.machineId);
    if (!executor) {
      throw new AppError(Errors.ROOM_NOT_ROUTABLE, { roomId, command, machineId: room.machineId });
    }
    return executor;
  }
}

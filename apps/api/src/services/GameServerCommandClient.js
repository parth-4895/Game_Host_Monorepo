import crypto from "crypto";
import os from "os";
import {
  COMMAND_STREAM_MAXLEN,
  GameCommandStreams,
  RESULT_TTL_SEC,
  fieldsToObject,
} from "@game-portal/data/redis/gameCommandStreams.js";
import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("api-commands");

export const DEFAULT_REPLY_WAIT_MS = 5000;
const READ_BLOCK_MS = 5000;
const RETRY_DELAY_MS = 1000;

// sends room commands to the game-server through redis streams (like a discord interaction):
// every command gets a requestId, the result is waited for up to waitMs,
// after that the caller gets { status: "pending", requestId } and the result
// can be read later with getResult(requestId)
//
// results: { status: "pending" } | { status: "done", ok: true, data } | { status: "done", ok: false, error: { code } }
// (code = packages/errors/errorCatalog.js)
export class GameServerCommandClient {
  #pending = new Map(); // requestId -> { resolve, timer }
  #running = false;
  #lastId = "0-0"; // the reply stream is new for every instance, so start at the beginning
  #loop = null;

  constructor({ redis, reader, roomStateRepo, instanceId, waitMs = DEFAULT_REPLY_WAIT_MS }) {
    this.redis = redis;
    this.reader = reader; // dedicated connection for the blocking XREAD
    this.roomStateRepo = roomStateRepo;
    this.waitMs = waitMs;
    this.instanceId =
      instanceId ?? `api-${os.hostname()}-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
    this.replyStream = GameCommandStreams.replies(this.instanceId);
  }

  start() {
    this.#running = true;
    this.#loop = this.#readLoop();
  }

  async stop() {
    this.#running = false;
    this.reader.disconnect();
    await this.#loop?.catch(() => {});
    for (const [requestId, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.resolve({ status: "pending", requestId });
    }
    this.#pending.clear();
  }

  // requestId can come from the client's Idempotency-Key so a retried request is not run twice
  async send({ command, userId, roomId = null, payload = {}, requestId = crypto.randomUUID() }) {
    const existing = await this.getResult(requestId, userId);
    if (existing) {
      log.debug({ requestId, command, status: existing.status }, "request already known (idempotency key), answering with it");
      return existing;
    }

    const stream = await this.#streamFor(command, roomId);
    const reply = this.#waitForReply(requestId); // registered before XADD so a fast reply is not missed

    await this.redis
      .multi()
      .set(
        GameCommandStreams.result(requestId),
        JSON.stringify({ status: "pending", requestId, command, userId }),
        "EX",
        RESULT_TTL_SEC,
      )
      .xadd(
        stream,
        "MAXLEN",
        "~",
        COMMAND_STREAM_MAXLEN,
        "*",
        "requestId", requestId,
        "command", command,
        "userId", userId,
        "roomId", roomId ?? "",
        "payload", JSON.stringify(payload),
        "replyTo", this.replyStream,
        "issuedAt", String(Date.now()),
      )
      .exec();
    log.debug({ requestId, command, userId, roomId, stream }, "command sent");

    const result = await reply;
    log.debug({ requestId, command, status: result.status, ok: result.ok, code: result.error?.code }, "command answered");
    return result;
  }

  // only the user who sent the command can read its result
  async getResult(requestId, userId) {
    const raw = await this.redis.get(GameCommandStreams.result(requestId));
    if (!raw) return null;
    const result = JSON.parse(raw);
    return result.userId === userId ? result : null;
  }

  // CREATE_ROOM goes to any machine, async match commands to any game worker (they carry the
  // whole match), everything else to the machine holding the room
  async #streamFor(command, roomId) {
    if (command === "CREATE_ROOM") {
      return GameCommandStreams.shared;
    }
    if (command.startsWith("ASYNC_")) {
      return GameCommandStreams.async;
    }
    let room;
    try {
      room = await this.roomStateRepo.getRoom(roomId);
    } catch {
      room = null;
    }
    if (!room || room.phase === "CLOSED") {
      throw new AppError(Errors.ROOM_NOT_FOUND, { roomId, command });
    }
    if (!room.machineId) {
      throw new AppError(Errors.ROOM_NOT_ROUTABLE, { roomId, command });
    }
    return GameCommandStreams.machine(room.machineId);
  }

  #waitForReply(requestId) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        resolve({ status: "pending", requestId }); // deferred, like discord's "thinking..."
      }, this.waitMs);
      this.#pending.set(requestId, { resolve, timer });
    });
  }

  async #readLoop() {
    while (this.#running) {
      try {
        const res = await this.reader.xread(
          "BLOCK",
          READ_BLOCK_MS,
          "STREAMS",
          this.replyStream,
          this.#lastId,
        );
        for (const [, entries] of res ?? []) {
          for (const [id, fields] of entries) {
            this.#lastId = id;
            const { requestId, result } = fieldsToObject(fields);
            const pending = this.#pending.get(requestId);
            if (!pending) continue; // already answered as pending, the client reads the result later
            clearTimeout(pending.timer);
            this.#pending.delete(requestId);
            pending.resolve(JSON.parse(result));
          }
        }
      } catch (err) {
        if (!this.#running) return;
        log.fail(new AppError(Errors.COMMAND_REPLY_READ_FAILED, { replyStream: this.replyStream }, err), "reply read failed, retrying", {}, "warn");
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      }
    }
  }
}

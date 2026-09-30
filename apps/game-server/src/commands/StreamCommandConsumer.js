import {
  GameCommandStreams,
  REPLY_STREAM_MAXLEN,
  REPLY_STREAM_TTL_SEC,
  RESULT_TTL_SEC,
  fieldsToObject,
} from "@game-portal/data/redis/gameCommandStreams.js";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("commands");

const BLOCK_MS = 2000;
const BATCH = 50;
const RETRY_DELAY_MS = 1000;

// reads room commands from the api server (redis streams, consumer group) in the main process
// - shared stream: CREATE_ROOM, any machine of the group takes it
// - this machine's stream: commands about rooms held here
// each command: run -> save the result by requestId -> reply to the api -> XACK, in one MULTI
// a command handed out again (crash before XACK) is answered from the saved result, never run twice
export class StreamCommandConsumer {
  #running = false;
  #loop = null;

  constructor({ redis, reader, machineId, commandHandler }) {
    this.redis = redis; // normal connection: GET / MULTI
    this.reader = reader; // dedicated connection for the blocking XREADGROUP
    this.machineId = machineId;
    this.commandHandler = commandHandler;
    this.streams = [GameCommandStreams.shared, GameCommandStreams.machine(machineId)];
    this.group = GameCommandStreams.consumerGroup;
  }

  async start() {
    for (const stream of this.streams) {
      try {
        await this.redis.xgroup("CREATE", stream, this.group, "$", "MKSTREAM");
      } catch (err) {
        if (!String(err.message).includes("BUSYGROUP")) throw err;
      }
    }
    this.#running = true;
    // commands this consumer read before a restart but never acknowledged
    await this.#drain("0");
    this.#loop = this.#readLoop();
  }

  async stop() {
    this.#running = false;
    this.reader.disconnect(); // ends the blocking read
    await this.#loop?.catch(() => {});
  }

  async #readLoop() {
    while (this.#running) {
      try {
        await this.#drain(">", BLOCK_MS);
      } catch (err) {
        if (!this.#running) return;
        log.fail(new AppError(Errors.COMMAND_STREAM_READ_FAILED, { streams: this.streams }, err), "command read failed, retrying", {}, "warn");
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      }
    }
  }

  // id "0" = own pending entries (no blocking), ">" = new entries
  async #drain(id, blockMs) {
    while (this.#running) {
      const args = ["GROUP", this.group, this.machineId, "COUNT", BATCH];
      if (blockMs) args.push("BLOCK", blockMs);
      const res = await this.reader.xreadgroup(
        ...args,
        "STREAMS",
        ...this.streams,
        ...this.streams.map(() => id),
      );
      const entries = (res ?? []).flatMap(([stream, list]) =>
        list.map(([entryId, fields]) => ({ stream, entryId, fields })),
      );
      for (const entry of entries) {
        await this.#process(entry);
      }
      // pending drain ends when nothing is left, the live loop returns after each read
      if (id !== "0" || entries.length === 0) return;
    }
  }

  async #process({ stream, entryId, fields }) {
    // an entry already acked shows up in a pending read with null fields
    if (!fields) {
      await this.redis.xack(stream, this.group, entryId);
      return;
    }
    const cmd = fieldsToObject(fields);
    const resultKey = GameCommandStreams.result(cmd.requestId);

    const saved = JSON.parse((await this.redis.get(resultKey)) ?? "null");
    let result;
    if (saved?.status === "done") {
      result = saved; // duplicate delivery, answer with what was already done
      log.debug({ requestId: cmd.requestId, command: cmd.command }, "duplicate command, answered from the saved result");
    } else {
      log.debug({ requestId: cmd.requestId, command: cmd.command, userId: cmd.userId, roomId: cmd.roomId || null, stream }, "command in");
      result = await this.#run(cmd);
    }

    const multi = this.redis.multi().set(resultKey, JSON.stringify(result), "EX", RESULT_TTL_SEC);
    if (cmd.replyTo) {
      multi
        .xadd(cmd.replyTo, "MAXLEN", "~", REPLY_STREAM_MAXLEN, "*", "requestId", cmd.requestId, "result", JSON.stringify(result))
        .expire(cmd.replyTo, REPLY_STREAM_TTL_SEC);
    }
    await multi.xack(stream, this.group, entryId).exec();
  }

  async #run(cmd) {
    const base = {
      status: "done",
      requestId: cmd.requestId,
      command: cmd.command,
      userId: cmd.userId,
      machineId: this.machineId,
    };
    try {
      const data = await this.commandHandler.run({
        command: cmd.command,
        userId: cmd.userId,
        roomId: cmd.roomId || null,
        payload: JSON.parse(cmd.payload ?? "{}"),
      });
      log.debug({ requestId: cmd.requestId, command: cmd.command }, "command done");
      return { ...base, ok: true, data, finishedAt: Date.now() };
    } catch (err) {
      // only the code goes back to the api
      const error = toAppError(err, Errors.COMMAND_FAILED, { command: cmd.command });
      log.fail(error, "command failed", { requestId: cmd.requestId, command: cmd.command, userId: cmd.userId }, error.status >= 500 ? "error" : "debug");
      return { ...base, ok: false, error: { code: error.code }, finishedAt: Date.now() };
    }
  }
}

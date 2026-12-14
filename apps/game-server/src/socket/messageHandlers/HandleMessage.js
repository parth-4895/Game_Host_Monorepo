import WebSocket from "ws";
import { CommandSchemas, validateMessage } from "@parthgoyal123/console-sdk-shared";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";
import { WS_COMMANDS } from "./wsCommands.js";

const log = getLogger("messages");
const MAX_MESSAGE_BYTES = 10 * 1024;

// handles every incoming ws message:
// 1. size check (>10kb dropped)
// 2. command must be enabled in wsCommands.js
// 3. shared envelope + command schema (zod)
// 4. room phase + host checks from wsCommands.js
// 5. route - SEND_ACTION goes to the room's worker, the game payload itself is
//    validated in the worker with the game's own schema
// the ws pipeline never touches a db, everything else goes through the api server
// the client only ever gets error codes (packages/errors/errorCatalog.js)
export class HandleMessage {
  // extraCommands (optional): { TYPE: { phases, hostOnly, schema, handler(ws, data, room), invalidError } }
  // commands brought by a transport module (webrtc signaling), validated with their own zod schema
  constructor(roomManager, workerRouter, matchService, reconnectionManager, workerHealth, extraCommands = {}) {
    this.roomManager = roomManager;
    this.extraCommands = extraCommands;
    this.workerHealth = workerHealth;
    this.workerRouter = workerRouter;
    this.matchService = matchService;
    this.reconnectionManager = reconnectionManager;
    this.handlers = {
      SEND_ACTION: (ws, data, room) => this.#sendAction(ws, data, room),
      START_MATCH: (ws) => this.matchService.startMatch(ws.roomId, ws.userId),
      LEAVE_MATCH: (ws) => this.reconnectionManager.markLeft(ws.roomId, ws.userId, "voluntary"),
      GET_MATCH: (ws, data, room) => this.reconnectionManager.sendSnapshot(ws, room),
      CLIENT_SUSPENDED: (ws, data, room) => (room.phase === "PLAYING" ? this.reconnectionManager.onSuspended(ws) : undefined),
      CLIENT_RESUMED: (ws) => this.reconnectionManager.onResumed(ws),
    };

    for (const type of Object.keys(WS_COMMANDS)) {
      if (!this.handlers[type] || !CommandSchemas[type]) {
        throw new AppError(Errors.WS_COMMAND_NOT_WIRED, { command: type });
      }
    }
    for (const [type, extra] of Object.entries(extraCommands)) {
      if (Object.hasOwn(WS_COMMANDS, type) || typeof extra.handler !== "function" || !extra.schema) {
        throw new AppError(Errors.WS_COMMAND_NOT_WIRED, { command: type, extra: true });
      }
    }
  }

  // messages of one socket are handled one after another, so actions keep the order they were sent in
  // (also across transports: messages from the player's DataChannel use the same queue)
  // source: "ws" | "rtc", for the logs
  handleMsg(ws, rawData, source = "ws") {
    ws.messageQueue = (ws.messageQueue ?? Promise.resolve())
      .then(() => this.#handle(ws, rawData, source))
      .catch((err) => {
        const error = toAppError(err);
        log.fail(error, "message handling failed", { userId: ws.userId, roomId: ws.roomId });
        this.#error(ws, error);
      });
  }

  async #handle(ws, rawData, source) {
    const ctx = { userId: ws.userId, roomId: ws.roomId, via: source };
    if (rawData.length > MAX_MESSAGE_BYTES) {
      return this.#refuse(ws, null, null, new AppError(Errors.WS_MESSAGE_TOO_LARGE, { ...ctx, bytes: rawData.length }));
    }

    let raw;
    try {
      raw = JSON.parse(rawData.toString());
    } catch {
      return this.#refuse(ws, null, null, new AppError(Errors.WS_INVALID_JSON, ctx));
    }

    const type = raw?.type;
    log.debug({ ...ctx, type, bytes: rawData.length }, "message in");
    const extra = Object.hasOwn(this.extraCommands, type) ? this.extraCommands[type] : null;
    const rule = Object.hasOwn(WS_COMMANDS, type) ? WS_COMMANDS[type] : extra;
    if (!rule) {
      return this.#refuse(ws, null, null, new AppError(Errors.WS_UNSUPPORTED_COMMAND, { ...ctx, type }));
    }

    let data;
    if (extra) {
      const parsed = extra.schema.safeParse(raw?.data ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
        return this.#refuse(ws, type, null, new AppError(extra.invalidError ?? Errors.WS_INVALID_MESSAGE, { ...ctx, type, issues }));
      }
      data = parsed.data;
    } else {
      const validation = validateMessage(type, "command", raw);
      if (!validation.valid) {
        return this.#refuse(ws, type, raw?.data, new AppError(Errors.WS_INVALID_MESSAGE, { ...ctx, type, issues: validation.error }));
      }
      data = validation.data;
    }

    const room = await this.roomManager.getRoomData(ws.roomId);
    if (!rule.phases.includes(room.phase)) {
      return this.#refuse(ws, type, data, new AppError(Errors.WRONG_PHASE, { ...ctx, type, phase: room.phase }));
    }
    if (rule.hostOnly && room.host !== ws.userId) {
      return this.#refuse(ws, type, data, new AppError(Errors.NOT_HOST, { ...ctx, type }));
    }

    try {
      await (extra ? extra.handler : this.handlers[type])(ws, data, room);
    } catch (err) {
      return this.#refuse(ws, type, data, toAppError(err));
    }
  }

  // while the room's worker restarts the action would be lost, the sdk retries it later
  async #sendAction(ws, data, room) {
    if (this.workerHealth && !this.workerHealth.isAvailable(room.assignedWorkerId)) {
      throw new AppError(Errors.WORKER_UNAVAILABLE, { roomId: room.roomId, workerId: room.assignedWorkerId });
    }
    await this.workerRouter.forwardAction(room, ws.userId, data);
  }

  // expected refusals are logged at debug, the client gets the code
  // a refused SEND_ACTION with a sequence is answered as ACTION_RESULT so the sdk can settle it
  #refuse(ws, type, data, error) {
    log.fail(error, "message refused", {}, error.status >= 500 ? "warn" : "debug");
    if (type === "SEND_ACTION" && typeof data?.sequence === "number") {
      return this.#send(ws, "ACTION_RESULT", {
        roomId: ws.roomId,
        accepted: false,
        sequence: data.sequence,
        actionId: data.actionId,
        errorCode: error.code,
      });
    }
    this.#error(ws, error);
  }

  #error(ws, error) {
    this.#send(ws, "ERROR", error.toClient());
  }

  #send(ws, type, data) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, data }));
    }
  }
}

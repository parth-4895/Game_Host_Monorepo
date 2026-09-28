import WebSocket from "ws";
import { CommandSchemas, validateMessage } from "@console/sdk-shared";
import { WS_COMMANDS } from "./wsCommands.js";

const MAX_MESSAGE_BYTES = 10 * 1024;

// handles every incoming ws message:
// 1. size check (>10kb dropped)
// 2. command must be enabled in wsCommands.js
// 3. shared envelope + command schema (zod)
// 4. room phase + host checks from wsCommands.js
// 5. route - SEND_ACTION goes to the room's worker, the game payload itself is
//    validated in the worker with the game's own schema
// the ws pipeline never touches a db, everything else goes through the api server
export class HandleMessage {
  constructor(roomManager, workerRouter, matchService, reconnectionManager, workerHealth) {
    this.roomManager = roomManager;
    this.workerHealth = workerHealth;
    this.workerRouter = workerRouter;
    this.matchService = matchService;
    this.reconnectionManager = reconnectionManager;
    this.handlers = {
      SEND_ACTION: (ws, data, room) => this.#sendAction(ws, data, room),
      START_MATCH: (ws) => this.#startMatch(ws),
      LEAVE_MATCH: (ws) => this.reconnectionManager.markLeft(ws.roomId, ws.userId, "voluntary"),
      GET_MATCH: (ws, data, room) => this.reconnectionManager.sendSnapshot(ws, room),
    };

    for (const type of Object.keys(WS_COMMANDS)) {
      if (!this.handlers[type] || !CommandSchemas[type]) {
        throw new Error(`[HandleMessage]: ${type} is enabled in wsCommands.js but has no handler or schema`);
      }
    }
  }

  // messages of one socket are handled one after another, so actions keep the order they were sent in
  handleMsg(ws, rawData) {
    ws.messageQueue = (ws.messageQueue ?? Promise.resolve())
      .then(() => this.#handle(ws, rawData))
      .catch((err) => {
        console.error(`[HandleMessage]: failed for ${ws.userId}`, err);
        this.#error(ws, "SERVER_ERROR", "unable to process the message");
      });
  }

  async #handle(ws, rawData) {
    if (rawData.length > MAX_MESSAGE_BYTES) {
      return this.#error(ws, "MESSAGE_TOO_LARGE", `messages are limited to ${MAX_MESSAGE_BYTES} bytes`);
    }

    let raw;
    try {
      raw = JSON.parse(rawData.toString());
    } catch {
      return this.#error(ws, "INVALID_JSON", "message is not valid json");
    }

    const type = raw?.type;
    const rule = Object.hasOwn(WS_COMMANDS, type) ? WS_COMMANDS[type] : null;
    if (!rule) {
      return this.#error(ws, "UNSUPPORTED_COMMAND", `${type} is not allowed over the websocket`);
    }

    const validation = validateMessage(type, "command", raw);
    if (!validation.valid) {
      return this.#error(ws, "INVALID_MESSAGE", validation.error);
    }
    const data = validation.data;

    const room = await this.roomManager.getRoomData(ws.roomId);
    if (!rule.phases.includes(room.phase)) {
      return this.#reject(ws, type, data, "WRONG_PHASE", `${type} is not allowed while the room is ${room.phase}`);
    }
    if (rule.hostOnly && room.host !== ws.userId) {
      return this.#reject(ws, type, data, "NOT_HOST", `only the host can send ${type}`);
    }

    await this.handlers[type](ws, data, room);
  }

  // while the room's worker restarts the action would be lost, the sdk retries it later
  async #sendAction(ws, data, room) {
    if (this.workerHealth && !this.workerHealth.isAvailable(room.assignedWorkerId)) {
      return this.#reject(ws, "SEND_ACTION", data, "WORKER_UNAVAILABLE", "the game server is recovering, retry shortly");
    }
    await this.workerRouter.forwardAction(room, ws.userId, data);
  }

  async #startMatch(ws) {
    try {
      await this.matchService.startMatch(ws.roomId, ws.userId);
    } catch (err) {
      this.#error(ws, "START_MATCH_FAILED", err.message);
    }
  }

  // a rejected SEND_ACTION is answered as ACTION_RESULT so the sdk can settle it by sequence
  #reject(ws, type, data, code, message) {
    if (type === "SEND_ACTION") {
      return this.#send(ws, "ACTION_RESULT", {
        roomId: ws.roomId,
        accepted: false,
        sequence: data.sequence,
        actionId: data.actionId,
        errorCode: code,
        reason: message,
      });
    }
    this.#error(ws, code, message);
  }

  #error(ws, code, message) {
    this.#send(ws, "ERROR", { code, message });
  }

  #send(ws, type, data) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, data }));
    }
  }
}

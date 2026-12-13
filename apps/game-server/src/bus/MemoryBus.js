import crypto from "crypto";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { BusKind, BusMessageSchema } from "./busSchema.js";
import { channels } from "./channels.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 3_000;
const GLOBAL_QUEUE = "__global";

export function createMemoryBus({ machineId, workerId = "worker-0", requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS }) {
  if (!machineId) throw new AppError(Errors.BUS_CONFIG_MISSING, { machineId });

  const hub = new MemoryBusHub();
  return {
    main: new MemoryBusClient({
      hub,
      inChannel: channels.mainIn(machineId),
      source: "main",
      requestTimeoutMs,
    }),
    worker: new MemoryBusClient({
      hub,
      inChannel: channels.workerIn(machineId, workerId),
      source: workerId,
      requestTimeoutMs,
    }),
  };
}

class MemoryBusHub {
  #clients = new Map();

  add(channel, client) {
    const clients = this.#clients.get(channel) ?? new Set();
    clients.add(client);
    this.#clients.set(channel, clients);
  }

  remove(channel, client) {
    const clients = this.#clients.get(channel);
    if (!clients) return;
    clients.delete(client);
    if (clients.size === 0) this.#clients.delete(channel);
  }

  deliver(channel, message) {
    const clients = this.#clients.get(channel);
    if (!clients) return;
    for (const client of clients) {
      const copy = JSON.parse(JSON.stringify(message));
      queueMicrotask(() => client.receive(copy));
    }
  }
}

export class MemoryBusClient {
  #handlers = new Map();
  #pending = new Map();
  #queues = new Map();
  #started = false;

  constructor({ hub, inChannel, source, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS }) {
    if (!hub || !inChannel || !source) {
      throw new AppError(Errors.BUS_CONFIG_MISSING, { inChannel, source });
    }
    this.hub = hub;
    this.inChannel = inChannel;
    this.source = source;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  async start() {
    if (this.#started) return;
    this.#started = true;
    this.hub.add(this.inChannel, this);
  }

  async stop() {
    if (!this.#started) return;
    this.#started = false;
    this.hub.remove(this.inChannel, this);
    for (const [correlationId, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new AppError(Errors.BUS_STOPPED, { correlationId }));
      this.#pending.delete(correlationId);
    }
  }

  close() {
    return this.stop();
  }

  on(kind, handler) {
    this.#handlers.set(kind, handler);
  }

  async publish(channel, kind, fields = {}) {
    const parsed = BusMessageSchema.safeParse({
      ...fields,
      kind,
      source: this.source,
      ts: Date.now(),
    });
    if (!parsed.success) {
      throw new AppError(Errors.BUS_INVALID_OUTGOING, { kind, channel, issues: parsed.error.issues });
    }
    this.hub.deliver(channel, parsed.data);
  }

  request(channel, kind, fields = {}, timeoutMs = this.requestTimeoutMs) {
    const correlationId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(correlationId);
        reject(new AppError(Errors.BUS_TIMEOUT, { kind, channel, roomId: fields.roomId, timeoutMs }));
      }, timeoutMs);
      this.#pending.set(correlationId, { resolve, reject, timer });
      this.publish(channel, kind, {
        ...fields,
        correlationId,
        replyTo: this.inChannel,
      }).catch((err) => {
        clearTimeout(timer);
        this.#pending.delete(correlationId);
        reject(err);
      });
    });
  }

  receive(message) {
    if (!this.#started) return;
    let msg;
    try {
      msg = BusMessageSchema.parse(message);
    } catch {
      return;
    }
    if (msg.kind === BusKind.ACK || msg.kind === BusKind.NACK) {
      this.#settle(msg);
      return;
    }
    const key = msg.roomId ?? GLOBAL_QUEUE;
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const current = previous.then(() => this.#dispatch(msg));
    this.#queues.set(key, current);
    current.finally(() => {
      if (this.#queues.get(key) === current) this.#queues.delete(key);
    });
  }

  async #dispatch(msg) {
    const isRequest = Boolean(msg.correlationId && msg.replyTo);
    try {
      const handler = this.#handlers.get(msg.kind);
      if (!handler) throw new AppError(Errors.BUS_NO_HANDLER, { kind: msg.kind, from: msg.source });
      const result = await handler(msg);
      if (isRequest) {
        await this.publish(msg.replyTo, BusKind.ACK, {
          correlationId: msg.correlationId,
          roomId: msg.roomId,
          payload: result,
        });
      }
    } catch (err) {
      if (!isRequest) return;
      const error = toAppError(err);
      await this.publish(msg.replyTo, BusKind.NACK, {
        correlationId: msg.correlationId,
        roomId: msg.roomId,
        payload: { code: error.code },
      });
    }
  }

  #settle(msg) {
    const pending = this.#pending.get(msg.correlationId);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.#pending.delete(msg.correlationId);
    if (msg.kind === BusKind.ACK) {
      pending.resolve(msg.payload);
      return;
    }
    const code = msg.payload?.code;
    pending.reject(
      code
        ? new AppError(code, { remote: msg.source, roomId: msg.roomId })
        : new AppError(Errors.BUS_REQUEST_REJECTED, { remote: msg.source, roomId: msg.roomId }),
    );
  }
}

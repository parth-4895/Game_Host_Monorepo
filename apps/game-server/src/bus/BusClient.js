import crypto from "crypto";
import { BusKind, BusMessageSchema } from "./busSchema.js";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("bus");

const DEFAULT_REQUEST_TIMEOUT_MS = 3000;
const GLOBAL_QUEUE = "__global";

// wrapper over redis pub/sub used by both the main process and the workers
// pub and sub are two separate redis connections (a subscribed connection cannot publish)
//
// ordering: incoming messages are handled one after another per roomId, so a slow
// handler (eg. loading a game) never lets a later message of the same room overtake it,
// while other rooms keep flowing
export class BusClient {
  #handlers = new Map();
  #pending = new Map();
  #queues = new Map();

  constructor({ pub, sub, inChannel, source, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS }) {
    if (!pub || !sub || !inChannel || !source) {
      throw new AppError(Errors.BUS_CONFIG_MISSING, { inChannel, source });
    }
    this.pub = pub;
    this.sub = sub;
    this.inChannel = inChannel;
    this.source = source;
    this.requestTimeoutMs = requestTimeoutMs;
    this.onRawMessage = (channel, raw) => {
      if (channel === this.inChannel) this.#receive(raw);
    };
  }

  async start() {
    this.sub.on("message", this.onRawMessage);
    await this.sub.subscribe(this.inChannel);
  }

  async stop() {
    this.sub.off("message", this.onRawMessage);
    await this.sub.unsubscribe(this.inChannel);
    for (const [correlationId, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new AppError(Errors.BUS_STOPPED, { correlationId }));
      this.#pending.delete(correlationId);
    }
  }

  // handler(msg) -> result; for requests the result is sent back in the ACK,
  // a thrown error is sent back as a NACK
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
    await this.pub.publish(channel, JSON.stringify(parsed.data));
    log.trace({ kind, channel, roomId: parsed.data.roomId, correlationId: parsed.data.correlationId }, "bus publish");
  }

  // publish and wait for the ACK/NACK of the receiver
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

  #receive(raw) {
    let msg;
    try {
      msg = BusMessageSchema.parse(JSON.parse(raw));
    } catch (err) {
      log.fail(new AppError(Errors.BUS_INVALID_INCOMING, { inChannel: this.inChannel }, err), "dropped a bus message", {}, "warn");
      return;
    }
    log.trace({ kind: msg.kind, from: msg.source, roomId: msg.roomId, correlationId: msg.correlationId }, "bus receive");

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

  // never rejects, so one failed message does not break the queue of its room
  async #dispatch(msg) {
    const isRequest = Boolean(msg.correlationId && msg.replyTo);
    try {
      const handler = this.#handlers.get(msg.kind);
      if (!handler) {
        throw new AppError(Errors.BUS_NO_HANDLER, { kind: msg.kind, from: msg.source });
      }
      const result = await handler(msg);
      if (isRequest) {
        await this.publish(msg.replyTo, BusKind.ACK, {
          correlationId: msg.correlationId,
          roomId: msg.roomId,
          payload: result,
        });
      }
    } catch (err) {
      const error = toAppError(err);
      log.fail(error, "bus message handling failed", { kind: msg.kind, from: msg.source, roomId: msg.roomId });
      if (isRequest) {
        // only the code crosses the process boundary
        await this.publish(msg.replyTo, BusKind.NACK, {
          correlationId: msg.correlationId,
          roomId: msg.roomId,
          payload: { code: error.code },
        }).catch((e) => log.fail(e, "unable to send NACK", { kind: msg.kind }));
      }
    }
  }

  #settle(msg) {
    const pending = this.#pending.get(msg.correlationId);
    if (!pending) return; // already timed out
    clearTimeout(pending.timer);
    this.#pending.delete(msg.correlationId);
    if (msg.kind === BusKind.ACK) {
      pending.resolve(msg.payload);
    } else {
      // the other side's error code becomes the local error (eg. E4009 no snapshot)
      const code = msg.payload?.code;
      pending.reject(
        code
          ? new AppError(code, { remote: msg.source, roomId: msg.roomId })
          : new AppError(Errors.BUS_REQUEST_REJECTED, { remote: msg.source, roomId: msg.roomId }),
      );
    }
  }
}

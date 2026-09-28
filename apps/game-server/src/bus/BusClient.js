import crypto from "crypto";
import { BusKind, BusMessageSchema } from "./busSchema.js";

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
      throw new Error("[BusClient]: pub, sub, inChannel and source are required");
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
      pending.reject(new Error("[BusClient]: stopped before a reply arrived"));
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
      throw new Error(`[BusClient]: invalid outgoing ${kind} - ${parsed.error.message}`);
    }
    await this.pub.publish(channel, JSON.stringify(parsed.data));
  }

  // publish and wait for the ACK/NACK of the receiver
  request(channel, kind, fields = {}, timeoutMs = this.requestTimeoutMs) {
    const correlationId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(correlationId);
        reject(new Error(`[BusClient]: ${kind} timed out after ${timeoutMs}ms`));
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
      console.error("[BusClient]: dropping invalid message", err.message);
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

  // never rejects, so one failed message does not break the queue of its room
  async #dispatch(msg) {
    const isRequest = Boolean(msg.correlationId && msg.replyTo);
    try {
      const handler = this.#handlers.get(msg.kind);
      if (!handler) {
        throw new Error(`no handler for ${msg.kind}`);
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
      console.error(`[BusClient]: ${msg.kind} from ${msg.source} failed - ${err.message}`);
      if (isRequest) {
        await this.publish(msg.replyTo, BusKind.NACK, {
          correlationId: msg.correlationId,
          roomId: msg.roomId,
          payload: { message: err.message },
        }).catch((e) => console.error("[BusClient]: unable to send NACK", e.message));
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
      pending.reject(new Error(`[BusClient]: request rejected - ${msg.payload?.message}`));
    }
  }
}

import { MemoryStreamPublisher } from "@game-portal/data/memory/MemoryStreamPublisher.js";
import { jsonCopy } from "@game-portal/data/memory/ttlMap.js";

/**
 * In-memory stream publisher that mirrors MemoryStreamPublisher while also
 * notifying local subscribers (`onEvent(stream, handler)` / `--db-adapter`).
 */
export class ObservableStreamPublisher {
  #inner;
  #listeners = new Map(); // stream -> Set<(event, id, stream) => Promise|void>
  #onError;

  constructor({ maxLen = 100_000, onError = (err, stream) => console.warn(`[stream:${stream}] listener error:`, err?.message ?? err) } = {}) {
    this.#inner = new MemoryStreamPublisher({ maxLen });
    this.#onError = onError;
  }

  get events() {
    return this.#inner.events;
  }

  subscribe(stream, handler) {
    const set = this.#listeners.get(stream) ?? new Set();
    set.add(handler);
    this.#listeners.set(stream, set);
    return () => {
      set.delete(handler);
      if (set.size === 0) this.#listeners.delete(stream);
    };
  }

  async publish(stream, event) {
    const id = await this.#inner.publish(stream, event);
    const listeners = new Set([
      ...(this.#listeners.get(stream) ?? []),
      ...(this.#listeners.get("*") ?? []),
    ]);
    for (const handler of listeners) {
      Promise.resolve()
        .then(() => handler(jsonCopy(event), id, stream))
        .catch((err) => this.#onError(err, stream));
    }
    return id;
  }
}

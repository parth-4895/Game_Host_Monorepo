export class TtlMap {
  #entries = new Map();

  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
  }

  set(key, value, ttlSeconds) {
    this.#entries.set(key, {
      value: jsonCopy(value),
      expiresAt: this.now() + ttlSeconds * 1_000,
    });
  }

  get(key) {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.#entries.delete(key);
      return null;
    }
    return jsonCopy(entry.value);
  }

  take(key) {
    const value = this.get(key);
    if (value !== null) this.#entries.delete(key);
    return value;
  }

  delete(key) {
    return this.#entries.delete(key);
  }
}

export function jsonCopy(value) {
  return JSON.parse(JSON.stringify(value));
}

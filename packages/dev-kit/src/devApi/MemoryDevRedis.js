// Self-contained in-memory TTL store for local dev-kit sessions/rate limits.
class LocalTtlMap {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.entries = new Map();
  }
  set(key, value, ttlSec) {
    this.entries.set(key, { value, expiresAt: this.now() + ttlSec * 1000 });
  }
  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() > entry.expiresAt) {
      this.entries.delete(key);
      return null;
    }
    return entry.value;
  }
  take(key) {
    const value = this.get(key);
    this.entries.delete(key);
    return value;
  }
}

export class MemoryDevRedis {
  constructor({ now = () => Date.now() } = {}) {
    this.values = new LocalTtlMap({ now });
  }
  async set(key, value, mode, seconds) {
    if (mode !== "EX") throw new Error("Local session storage requires EX expiry");
    this.values.set(key, value, seconds);
    return "OK";
  }
  async get(key) { return this.values.get(key); }
  async getdel(key) { return this.values.take(key); }
  multi() {
    let key;
    let ttl;
    const tx = {
      incr(k) { key = k; return tx; },
      expire(k, seconds) { if (k !== key) throw new Error("Unexpected limiter key"); ttl = seconds; return tx; },
      exec: async () => {
        const count = (this.values.get(key) ?? 0) + 1;
        this.values.set(key, count, ttl);
        return [[null, count], [null, 1]];
      },
    };
    return tx;
  }
}

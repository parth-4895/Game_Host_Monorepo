import { TtlMap } from "@game-portal/data/memory/ttlMap.js";

// Only the session and fixed-window limiter commands used by the reused API routers.
export class MemoryDevRedis {
  constructor({ now = () => Date.now() } = {}) { this.values = new TtlMap({ now }); }
  async set(key, value, mode, seconds) {
    if (mode !== "EX") throw new Error("Local session storage requires EX expiry");
    this.values.set(key, value, seconds); return "OK";
  }
  async get(key) { return this.values.get(key); }
  async getdel(key) { return this.values.take(key); }
  multi() {
    let key, ttl;
    const tx = {
      incr(k) { key = k; return tx; },
      expire(k, seconds) { if (k !== key) throw new Error("Unexpected limiter key"); ttl = seconds; return tx; },
      exec: async () => {
        const count = (this.values.get(key) ?? 0) + 1;
        this.values.set(key, count, ttl); return [[null, count], [null, 1]];
      },
    };
    return tx;
  }
}

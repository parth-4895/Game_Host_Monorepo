// Minimal in-memory stand-ins for the parts of ioredis / pg the tests touch.

/** Enough of an ioredis connection for runOnceRedis and StreamConsumer._process. */
export class FakeRedisConn {
  constructor() {
    this.kv = new Map();
    this.applied = [];      // commands that made it through EXEC
    this.acked = [];
    this.deadLetters = [];
    this.failNextExec = false;
    this.beforeExec = null; // hook to simulate a concurrent writer
    this.watching = null;
  }

  async watch(key) { this.watching = { key, value: this.kv.get(key) }; }
  async unwatch() { this.watching = null; }
  async exists(key) { return this.kv.has(key) ? 1 : 0; }

  multi() {
    const queued = [];
    const proxy = new Proxy({}, {
      get: (_, cmd) => {
        // Real ioredis multis aren't thenables; without this, `await multi`
        // would treat the proxy as a never-settling promise.
        if (cmd === 'then') return undefined;
        if (cmd === 'exec') {
          return async () => {
            this.beforeExec?.();
            const w = this.watching;
            this.watching = null;
            if (w && this.kv.get(w.key) !== w.value) return null;
            if (this.failNextExec) {
              this.failNextExec = false;
              throw new Error('EXEC failed');
            }
            const results = [];
            for (const [name, args] of queued) {
              if (name === 'set') this.kv.set(args[0], args[1]);
              this.applied.push([name, ...args]);
              results.push([null, 'OK']);
            }
            return results;
          };
        }
        return (...args) => { queued.push([cmd, args]); return proxy; };
      },
    });
    return proxy;
  }

  async xack(stream, group, id) { this.acked.push(id); return 1; }
  async xadd(stream, ...args) { this.deadLetters.push({ stream, args }); return '1-0'; }
}

/** pg Pool whose clients run a scripted handler per query. */
export class FakePool {
  constructor() {
    this.processed = new Set();
    this.log = [];
  }

  async connect() {
    const pool = this;
    let pending = [];
    return {
      async query(sql, params = []) {
        const s = sql.trim().split(/\s+/).slice(0, 3).join(' ');
        pool.log.push(s);
        if (s.startsWith('BEGIN')) { pending = []; return { rows: [], rowCount: 0 }; }
        if (s.startsWith('COMMIT')) { pending.forEach((k) => pool.processed.add(k)); return { rows: [], rowCount: 0 }; }
        if (s.startsWith('ROLLBACK')) { pending = []; return { rows: [], rowCount: 0 }; }
        if (s.startsWith('INSERT INTO processed_events')) {
          const k = `${params[0]}|${params[1]}`;
          if (pool.processed.has(k)) return { rows: [], rowCount: 0 };
          pending.push(k);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release() {},
    };
  }
}

/**
 * Global static edge-delay controller for dev-kit HTTP and WebSocket servers.
 * - delayMs === 0 with empty queues incurs zero timer overhead.
 * - Non-zero delay schedules monotonic FIFO queues per socket direction (no overtaking)
 *   without ever blocking GameWorker or other sockets.
 */
export function createDelayController({
  delayMs = 0,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  let currentDelayMs = validateDelay(delayMs);

  function validateDelay(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0 || num > 30_000) {
      throw new Error("delayMs must be a number between 0 and 30000");
    }
    return Math.round(num);
  }

  function httpMiddleware({ skipPrefixes = ["/__dev/", "/dashboard"] } = {}) {
    return (req, res, next) => {
      const ms = currentDelayMs;
      if (ms <= 0 || skipPrefixes.some((p) => req.url.startsWith(p))) {
        next();
        return;
      }
      let done = false;
      const onClose = () => {
        done = true;
        clearTimer(timer);
      };
      res.once("close", onClose);
      const timer = setTimer(() => {
        res.removeListener("close", onClose);
        if (!done) next();
      }, ms);
    };
  }

  function wrapSocket(ws) {
    const queues = { in: [], out: [] };
    const timers = { in: null, out: null };
    let closed = false;

    const rawSend = ws.send.bind(ws);
    const rawOn = ws.on.bind(ws);

    const clear = () => {
      for (const dir of ["in", "out"]) {
        if (timers[dir] !== null) {
          clearTimer(timers[dir]);
          timers[dir] = null;
        }
        queues[dir].length = 0;
      }
    };

    const drain = (dir) => {
      timers[dir] = null;
      while (!closed && queues[dir][0]?.at <= now()) {
        queues[dir].shift().fn();
      }
      if (!closed && queues[dir].length) {
        timers[dir] = setTimer(() => drain(dir), Math.max(0, queues[dir][0].at - now()));
      }
    };

    const schedule = (dir, fn) => {
      if (closed) return;
      const ms = currentDelayMs;
      if (ms <= 0 && queues[dir].length === 0) {
        fn();
        return;
      }
      const q = queues[dir];
      const at = Math.max(now() + ms, q.at(-1)?.at ?? 0);
      q.push({ at, fn });
      if (timers[dir] === null) drain(dir);
    };

    ws.send = (data, ...rest) => {
      schedule("out", () => {
        if (ws.readyState === 1) rawSend(data, ...rest);
      });
    };

    ws.on = (event, listener) => {
      if (event === "message") {
        return rawOn("message", (data, isBinary) => {
          schedule("in", () => listener(data, isBinary));
        });
      }
      return rawOn(event, listener);
    };

    rawOn("close", () => {
      closed = true;
      clear();
    });

    return ws;
  }

  return {
    get delayMs() {
      return currentDelayMs;
    },
    setDelayMs(value) {
      currentDelayMs = validateDelay(value);
      return currentDelayMs;
    },
    httpMiddleware,
    wrapSocket,
  };
}

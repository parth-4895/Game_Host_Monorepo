// Fixed-window rate limiter backed by Redis, so the limit holds across API
// instances. Keyed by the authenticated user when there is one, else by IP.
//
// Fails open: if Redis is down, requests are let through rather than taking
// the whole API offline with it.

/**
 * @param {import('ioredis').Redis} redis
 * @param {{ name: string, limit: number, windowSec: number }} opts
 */
export function rateLimit(redis, { name, limit, windowSec }) {
  return async (req, res, next) => {
    const who = req.user?.userId ?? req.ip;
    const window = Math.floor(Date.now() / 1000 / windowSec);
    const key = `ratelimit:${name}:${who}:${window}`;

    let count;
    try {
      const [[, n]] = await redis.multi().incr(key).expire(key, windowSec).exec();
      count = n;
    } catch (err) {
      console.warn(`[rateLimit:${name}] Redis unavailable, allowing request:`, err.message);
      return next();
    }

    res.setHeader("RateLimit-Limit", String(limit));
    res.setHeader("RateLimit-Remaining", String(Math.max(0, limit - count)));
    if (count > limit) {
      const retryAfter = windowSec - (Math.floor(Date.now() / 1000) % windowSec);
      res.setHeader("Retry-After", String(retryAfter));
      return res.status(429).json({ error: "Too many requests", code: "RATE_LIMITED" });
    }
    next();
  };
}

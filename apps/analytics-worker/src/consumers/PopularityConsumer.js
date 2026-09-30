// session.events → cumulative per-game stats (sessions, duration, completion,
// unique players, rolling 30-day count). HINCRBY is an increment, so the
// writes commit together with the dedupe marker via runOnceRedis.
// (PFADD and the 30-day ZADD happen to be idempotent already; they ride
// along in the same MULTI for free.)

import { StreamConsumer, Streams, SessionEventType, runOnceRedis } from '@game-portal/data';

export class PopularityConsumer extends StreamConsumer {
  constructor({ redis, popularityRepo, ...opts }) {
    super({ redis, stream: Streams.SESSION_EVENTS, group: 'analytics:popularity', ...opts });
    this.popularityRepo = popularityRepo;
  }

  async handle(event, messageId) {
    const { type, gameId, userId, regionCode, sessionId, at } = event;
    if (type !== SessionEventType.STARTED && type !== SessionEventType.ENDED) return;

    await runOnceRedis(this.conn, `processed:${this.group}:${messageId}`, async (multi) => {
      if (type === SessionEventType.STARTED) {
        await this.popularityRepo.recordSessionStart(gameId, userId, regionCode, multi);
        await this.popularityRepo.recordRolling30DayCount(gameId, sessionId, at, multi);
      } else {
        const durationMs = Math.max(0, Math.round(event.durationMs ?? 0));
        await this.popularityRepo.recordSessionEnd(gameId, userId, regionCode, durationMs, Boolean(event.completed), multi);
      }
    });
  }
}

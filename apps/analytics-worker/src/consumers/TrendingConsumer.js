// session.events → today's trending buckets.
// ZINCRBY is not idempotent, so writes go through runOnceRedis keyed by the
// stream message id.

import { StreamConsumer, Streams, SessionEventType, runOnceRedis } from '@game-portal/data';

export class TrendingConsumer extends StreamConsumer {
  constructor({ redis, trendingScorer, ...opts }) {
    super({ redis, stream: Streams.SESSION_EVENTS, group: 'analytics:trending', ...opts });
    this.trendingScorer = trendingScorer;
  }

  async handle(event, messageId) {
    if (event.type !== SessionEventType.STARTED) return;

    await runOnceRedis(this.conn, `processed:${this.group}:${messageId}`, (multi) => {
      this.trendingScorer.recordSession(multi, event.gameId, event.regionCode, event.at);
    });
  }
}

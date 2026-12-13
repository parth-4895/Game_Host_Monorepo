// match.completed → circles.stats[gameId] { matchesPlayed, lastMatchAt } for
// every circle that had at least two of the match's players in it (the
// circle "played together"). Increments, so it runs inside runOncePostgres.

import { StreamConsumer, Streams, runOncePostgres } from '@game-portal/data';

export class CircleStatsConsumer extends StreamConsumer {
  constructor({ redis, pool, matchStatsRepo, ...opts }) {
    super({ redis, stream: Streams.MATCH_COMPLETED, group: 'analytics:circle-stats', ...opts });
    this.pool = pool;
    this.matchStatsRepo = matchStatsRepo;
  }

  async handle(event, messageId) {
    if (event.wasAbandoned || !Array.isArray(event.playerIds) || event.playerIds.length < 2) return;
    const completedAt = new Date(event.completedAt ?? Date.now());

    await runOncePostgres(this.pool, this.group, messageId, async (client) => {
      const circles = await this.matchStatsRepo.findSharedCircles(event.playerIds, client);
      for (const circleId of circles.keys()) {
        await this.matchStatsRepo.incrementCircleMatch(circleId, event.gameId, completedAt, client);
      }
    });
  }
}

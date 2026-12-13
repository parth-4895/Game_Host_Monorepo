// match.completed → cross-game platform score.
//
// Point values are placeholders until the product rules are decided; they
// live here as one object so changing them is a one-line edit.
// Abandoned matches award nothing.

import { StreamConsumer, Streams, runOncePostgres } from '@game-portal/data';

export const PLATFORM_POINTS = {
  participation: 10,
  win: 25,
  draw: 10,
};

export function pointsFor(result) {
  let points = PLATFORM_POINTS.participation;
  if (result.outcome === 'win') points += PLATFORM_POINTS.win;
  else if (result.outcome === 'draw') points += PLATFORM_POINTS.draw;
  return points;
}

export class PlatformScoreConsumer extends StreamConsumer {
  constructor({ redis, pool, platformScoreRepo, ...opts }) {
    super({ redis, stream: Streams.MATCH_COMPLETED, group: 'analytics:platform-score', ...opts });
    this.pool = pool;
    this.platformScoreRepo = platformScoreRepo;
  }

  async handle(event, messageId) {
    if (event.wasAbandoned || !Array.isArray(event.results) || event.results.length === 0) return;

    await runOncePostgres(this.pool, this.group, messageId, async (client) => {
      for (const result of event.results) {
        await this.platformScoreRepo.applyMatchResult(result.userId, {
          points: pointsFor(result),
          won: result.outcome === 'win',
        }, client);
      }
    });

    // Outside the transaction and even for duplicates: the cache copy uses
    // absolute values from Postgres, so this also heals a crash that
    // happened between an earlier commit and its cache update.
    await this.platformScoreRepo.syncCache(event.results.map((r) => r.userId));
  }
}

// match.completed → pairwise win/loss/draw records between players who share
// a circle (head_to_head is scoped per circle).
//
// A per-row "last_processed_match_id" would NOT make this idempotent: if
// match A is redelivered after match B was processed, A counts again. The
// processed_events row written in the same transaction does.

import { StreamConsumer, Streams, runOncePostgres } from '@game-portal/data';

const OUTCOME_RANK = { win: 1, draw: 2, loss: 3 };

/**
 * Compare two players' results. Placement (1 = best) wins when both have one;
 * otherwise fall back to the outcome label.
 * @returns {1 | -1 | 0}  1 = a beat b, -1 = b beat a, 0 = draw
 */
export function compareResults(a, b) {
  const hasPlacement = Number.isFinite(a?.placement) && Number.isFinite(b?.placement);
  const ra = hasPlacement ? a.placement : OUTCOME_RANK[a?.outcome] ?? 2;
  const rb = hasPlacement ? b.placement : OUTCOME_RANK[b?.outcome] ?? 2;
  if (ra === rb) return 0;
  return ra < rb ? 1 : -1;
}

/** Every unordered pair from a list. */
export function pairs(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) out.push([items[i], items[j]]);
  }
  return out;
}

export class HeadToHeadConsumer extends StreamConsumer {
  constructor({ redis, pool, matchStatsRepo, ...opts }) {
    super({ redis, stream: Streams.MATCH_COMPLETED, group: 'analytics:head-to-head', ...opts });
    this.pool = pool;
    this.matchStatsRepo = matchStatsRepo;
  }

  async handle(event, messageId) {
    if (event.wasAbandoned || !Array.isArray(event.results) || event.results.length < 2) return;

    const resultByUser = new Map(event.results.map((r) => [r.userId, r]));

    await runOncePostgres(this.pool, this.group, messageId, async (client) => {
      const circles = await this.matchStatsRepo.findSharedCircles([...resultByUser.keys()], client);

      for (const [circleId, members] of circles) {
        for (const [userA, userB] of pairs(members)) {
          const cmp = compareResults(resultByUser.get(userA), resultByUser.get(userB));
          await this.matchStatsRepo.incrementHeadToHead(circleId, userA, userB, event.gameId, {
            aWins: cmp === 1 ? 1 : 0,
            bWins: cmp === -1 ? 1 : 0,
            draws: cmp === 0 ? 1 : 0,
          }, client);
        }
      }
    });
  }
}

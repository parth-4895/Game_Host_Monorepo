// Increment-style writes for match.completed consumers. Deliberately separate
// from PostgresCircleRepo.upsertHeadToHead/updateStats: those merge caller
// supplied JSON (overwrite, not add) on their own pool connection, so they
// can't take part in the consumer's idempotency transaction.

import { MatchStatsRepository } from '../interfaces/MatchStatsRepository.js';

export class PostgresMatchStatsRepo extends MatchStatsRepository {
  constructor(pool) {
    super();
    this.pool = pool;
  }

  async findSharedCircles(userIds, db = this.pool) {
    if (userIds.length < 2) return new Map();
    const { rows } = await db.query(
      `SELECT circle_id, array_agg(member_id) AS members
       FROM circle_members
       WHERE member_id = ANY($1::uuid[])
       GROUP BY circle_id
       HAVING count(*) >= 2`,
      [userIds],
    );
    return new Map(rows.map((r) => [r.circle_id, r.members]));
  }

  async incrementHeadToHead(circleId, userA, userB, gameId, { aWins, bWins, draws }, db = this.pool) {
    // head_to_head requires user_a < user_b; flip the win counts with the users.
    const swap = userA > userB;
    const [a, b] = swap ? [userB, userA] : [userA, userB];
    const [winsA, winsB] = swap ? [bWins, aWins] : [aWins, bWins];

    await db.query(
      `INSERT INTO head_to_head (circle_id, user_a, user_b, game_id, stats)
       VALUES ($1, $2, $3, $4, jsonb_build_object(
         'a_wins', $5::int, 'b_wins', $6::int, 'draws', $7::int, 'matches', 1))
       ON CONFLICT ON CONSTRAINT uq_head_to_head DO UPDATE SET
         stats = COALESCE(head_to_head.stats, '{}'::jsonb) || jsonb_build_object(
           'a_wins',  COALESCE((head_to_head.stats->>'a_wins')::int, 0)  + $5::int,
           'b_wins',  COALESCE((head_to_head.stats->>'b_wins')::int, 0)  + $6::int,
           'draws',   COALESCE((head_to_head.stats->>'draws')::int, 0)   + $7::int,
           'matches', COALESCE((head_to_head.stats->>'matches')::int, 0) + 1),
         updated_at = now()`,
      [circleId, a, b, gameId, winsA, winsB, draws],
    );
  }

  async incrementCircleMatch(circleId, gameId, completedAt, db = this.pool) {
    // Same stats[gameId] layout PostgresCircleRepo.updateStats uses.
    await db.query(
      `UPDATE circles
       SET stats = jsonb_set(
             COALESCE(stats, '{}'::jsonb),
             ARRAY[$2::text],
             COALESCE(stats->$2::text, '{}'::jsonb) || jsonb_build_object(
               'matchesPlayed', COALESCE((stats->$2::text->>'matchesPlayed')::int, 0) + 1,
               'lastMatchAt', $3::timestamptz),
             true),
           updated_at = now()
       WHERE id = $1`,
      [circleId, gameId, completedAt],
    );
  }
}

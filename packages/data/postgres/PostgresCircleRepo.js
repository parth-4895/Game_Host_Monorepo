import { CircleRepository } from '../interfaces/CircleRepository.js';

export class PostgresCircleRepo extends CircleRepository {
  constructor(pool, redis) {
    super();
    this.pool = pool;
    this.redis = redis;
  }

  async createCircle(name, type, creatorId) {
    if (!creatorId || typeof creatorId !== 'string') {
      throw new Error('createCircle: creatorId must be a valid uuid string');
    }

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `INSERT INTO circles(name, type, host_id, creator_id, mem_count)
         VALUES($1,$2,$3,$4,$5)
         RETURNING *`,
        [name, type, creatorId, creatorId, 1]
      );
      return rows[0];
    } catch (err) {
      console.error('Error executing createCircle in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async findById(circleId) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT * FROM circles WHERE id = $1`,
        [circleId]
      );
      return result.rows[0] ?? null;
    } catch (err) {
      console.error('Error executing findById in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async findByMember(userId) {
    const key = `user_circles:${userId}`;

    const exists = await this.redis.exists(key);
    if (exists) {
      return this.redis.smembers(key); // array of circleId strings
    }

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT circle_id FROM circle_members WHERE member_id = $1`,
        [userId]
      );
      const circleIds = rows.map(r => r.circle_id);

      if (circleIds.length > 0) {
        await this.redis.sadd(key, ...circleIds);
      }
      return circleIds;
    } catch (err) {
      console.error('Error executing findByMember in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async addMember(circleId, userId, role) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO circle_members(circle_id, member_id, role)
         VALUES($1,$2,$3)`,
        [circleId, userId, role]
      );
      await client.query(
        `UPDATE circles SET mem_count = mem_count + 1, updated_at = now() WHERE id = $1`,
        [circleId]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error executing addMember in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }

    const pipeline = this.redis.pipeline();
    pipeline.sadd(`user_circles:${userId}`, circleId);
    pipeline.sadd(`circle_members:${circleId}`, userId);
    // Invalidate the detail caches — membership shape has changed.
    pipeline.del(`circle_members_detail:${circleId}`);
    pipeline.del(`user_circles_detail:${userId}`);
    await pipeline.exec();
  }

  async removeMember(circleId, userId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM circle_members WHERE circle_id = $1 AND member_id = $2`,
        [circleId, userId]
      );
      await client.query(
        `UPDATE circles SET mem_count = GREATEST(mem_count - 1, 0), updated_at = now() WHERE id = $1`,
        [circleId]
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error executing removeMember in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }

    const pipeline = this.redis.pipeline();
    pipeline.srem(`user_circles:${userId}`, circleId);
    pipeline.srem(`circle_members:${circleId}`, userId);
    // Invalidate the detail caches — membership shape has changed.
    pipeline.del(`circle_members_detail:${circleId}`);
    pipeline.del(`user_circles_detail:${userId}`);
    await pipeline.exec();
  }

  async getMembers(circleId) {
    const key = `circle_members:${circleId}`;

    const exists = await this.redis.exists(key);
    if (exists) {
      return this.redis.smembers(key); // array of userId strings
    }

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT member_id FROM circle_members WHERE circle_id = $1`,
        [circleId]
      );
      const memberIds = rows.map(r => r.member_id);

      if (memberIds.length > 0) {
        await this.redis.sadd(key, ...memberIds);
      }
      return memberIds;
    } catch (err) {
      console.error('Error executing getMembers in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateStats(circleId, gameId, sessionData) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `UPDATE circles
         SET stats = jsonb_set(
               COALESCE(stats, '{}'::jsonb),
               ARRAY[$2::text],
               COALESCE(stats->$2::text, '{}'::jsonb) || $3::jsonb,
               true
             ),
             updated_at = now()
         WHERE id = $1
         RETURNING stats`,
        [circleId, gameId, JSON.stringify(sessionData)]
      );
      return rows[0]?.stats ?? null;
    } catch (err) {
      console.error('Error executing updateStats in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async getHeadToHead(userA, userB, gameId) {
    // enforce canonical ordering required by chk_user_order
    const [a, b] = userA < userB ? [userA, userB] : [userB, userA];

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT * FROM head_to_head
         WHERE user_a = $1 AND user_b = $2 AND game_id = $3`,
        [a, b, gameId]
      );
      return rows[0] ?? null;
    } catch (err) {
      console.error('Error executing getHeadToHead in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async upsertHeadToHead(userA, userB, gameId, result) {
    const [a, b] = userA < userB ? [userA, userB] : [userB, userA];

    // NOTE: caller-supplied win/loss counts in `result` should already be
    // expressed relative to (a, b) in canonical order, not (userA, userB).

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `INSERT INTO head_to_head(circle_id, user_a, user_b, game_id, stats)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT ON CONSTRAINT uq_head_to_head
         DO UPDATE SET
           stats = head_to_head.stats || EXCLUDED.stats,
           updated_at = now()
         RETURNING *`,
        [result.circleId, a, b, gameId, JSON.stringify(result.stats ?? result)]
      );
      return rows[0];
    } catch (err) {
      console.error('Error executing upsertHeadToHead in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async reassignRoles(circleId, userId, newRole) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      if (newRole === 'host') {
        // demote current host to co-host, keep circles.host_id in sync
        await client.query(
          `UPDATE circle_members SET role = 'co-host'
           WHERE circle_id = $1 AND role = 'host'`,
          [circleId]
        );
        await client.query(
          `UPDATE circles SET host_id = $2, updated_at = now() WHERE id = $1`,
          [circleId, userId]
        );
      }

      const { rows } = await client.query(
        `UPDATE circle_members SET role = $3
         WHERE circle_id = $1 AND member_id = $2
         RETURNING *`,
        [circleId, userId, newRole]
      );

      await client.query('COMMIT');

      // Invalidate detail caches — role has changed for this member.
      const pipeline = this.redis.pipeline();
      pipeline.del(`circle_members_detail:${circleId}`);
      pipeline.del(`user_circles_detail:${userId}`);
      await pipeline.exec();

      return rows[0] ?? null;
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error executing reassignRoles in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async reassignHost(circleId) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // prefer promoting the longest-tenured co-host; fall back to member
      const { rows: candidates } = await client.query(
        `SELECT member_id, role FROM circle_members
         WHERE circle_id = $1 AND role IN ('co-host','member')
         ORDER BY (role = 'co-host') DESC, joined_at ASC
         LIMIT 1`,
        [circleId]
      );

      if (candidates.length === 0) {
        await client.query('ROLLBACK');
        return null; // no one left to promote
      }

      const newHostId = candidates[0].member_id;

      await client.query(
        `UPDATE circle_members SET role = 'co-host'
         WHERE circle_id = $1 AND role = 'host'`,
        [circleId]
      );
      await client.query(
        `UPDATE circle_members SET role = 'host'
         WHERE circle_id = $1 AND member_id = $2`,
        [circleId, newHostId]
      );
      await client.query(
        `UPDATE circles SET host_id = $2, updated_at = now() WHERE id = $1`,
        [circleId, newHostId]
      );

      await client.query('COMMIT');
      return newHostId;
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error executing reassignHost in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteCircle(circleId) {
    const client = await this.pool.connect();
    let memberIds = [];
    try {
      await client.query('BEGIN');

      const { rows } = await client.query(
        `DELETE FROM circle_members WHERE circle_id = $1 RETURNING member_id`,
        [circleId]
      );
      memberIds = rows.map(r => r.member_id);

      const { rowCount } = await client.query(
        `DELETE FROM circles WHERE id = $1`,
        [circleId]
      );

      await client.query('COMMIT');
      if (rowCount === 0) return false;
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error executing deleteCircle in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }

    const pipeline = this.redis.pipeline();
    pipeline.del(`circle_members:${circleId}`);
    pipeline.del(`circle_members_detail:${circleId}`);
    for (const userId of memberIds) {
      pipeline.srem(`user_circles:${userId}`, circleId);
      pipeline.del(`user_circles_detail:${userId}`);
    }
    await pipeline.exec();

    return true;
  }

  // ---------------------------------------------------------------------------
  // Detail queries
  // ---------------------------------------------------------------------------

  /**
   * Returns full membership details for every member of a circle.
   * Result shape: [{ memberId, role, joinedAt }, ...] ordered by joined_at ASC.
   *
   * Caching: Redis string key `circle_members_detail:{circleId}` (JSON), TTL 60 s.
   * Invalidated by: addMember, removeMember, reassignRoles, deleteCircle.
   */
  async getMembersWithDetails(circleId) {
    const key = `circle_members_detail:${circleId}`;

    const cached = await this.redis.get(key);
    if (cached) {
      return JSON.parse(cached);
    }

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT member_id, role, joined_at
         FROM   circle_members
         WHERE  circle_id = $1
         ORDER  BY joined_at ASC`,
        [circleId]
      );

      const result = rows.map(r => ({
        memberId: r.member_id,
        role:     r.role,
        joinedAt: r.joined_at,
      }));

      // Cache for 60 s. An empty array is valid (circle with no members).
      await this.redis.set(key, JSON.stringify(result), 'EX', 60);
      return result;
    } catch (err) {
      console.error('Error executing getMembersWithDetails in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Returns every circle a user has joined, enriched with their membership context.
   * Result shape:
   *   [{
   *     circle:   { id, name, type, hostId, creatorId, memCount, stats, createdAt, updatedAt },
   *     role:     string,
   *     joinedAt: Date,
   *   }, ...]
   * Ordered by joined_at DESC (most recently joined first).
   *
   * Caching: Redis string key `user_circles_detail:{userId}` (JSON), TTL 60 s.
   * Invalidated by: addMember, removeMember, reassignRoles, deleteCircle.
   */
  async getCirclesWithMembership(userId) {
    const key = `user_circles_detail:${userId}`;

    const cached = await this.redis.get(key);
    if (cached) {
      return JSON.parse(cached);
    }

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT c.id,
                c.name,
                c.type,
                c.host_id,
                c.creator_id,
                c.mem_count,
                c.stats,
                c.created_at,
                c.updated_at,
                cm.role,
                cm.joined_at
         FROM   circle_members cm
         JOIN   circles c ON c.id = cm.circle_id
         WHERE  cm.member_id = $1
         ORDER  BY cm.joined_at DESC`,
        [userId]
      );

      const result = rows.map(r => ({
        circle: {
          id:        r.id,
          name:      r.name,
          type:      r.type,
          hostId:    r.host_id,
          creatorId: r.creator_id,
          memCount:  r.mem_count,
          stats:     r.stats,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        },
        role:     r.role,
        joinedAt: r.joined_at,
      }));

      // Cache for 60 s.
      await this.redis.set(key, JSON.stringify(result), 'EX', 60);
      return result;
    } catch (err) {
      console.error('Error executing getCirclesWithMembership in PostgresCircleRepo', err);
      throw err;
    } finally {
      client.release();
    }
  }
}


//-----------------------------CONSIDER AGAIN----------------------------------------
//The reassign host function works on the principle of selecting the longest staying member. Do we need to change it in the future as this is not the best practice.
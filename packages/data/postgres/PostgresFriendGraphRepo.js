import { FriendGraphRepository } from '../interfaces/FriendGraphRepository.js';

export class PostgresFriendGraphRepo extends FriendGraphRepository {
  constructor(pool, redis) {
    super();
    this.pool = pool;
    this.redis = redis;
  }

  _friendSetKey(userId) {
    return `friend_set:${userId}`;
  }

  async _cacheFriendSet(userId, ids) {
    if (!ids || ids.length === 0) return;
    const key = this._friendSetKey(userId);

    try {
      await Promise.all([this.redis.sadd(key, ...ids), this.redis.expire(key, 86400)]);
    } catch (err) {
      console.error(`Failed to cache friend set for ${userId}`, err);
    }
  }

  /**
   * Drop both users' cached friend sets. We invalidate rather than SADD/SREM:
   * mutating a key that was never fully populated would create a partial set
   * that fetchFriendIds then trusts as the complete friend list.
   */
  async _invalidateFriendSets(userA, userB) {
    try {
      await this.redis.del(this._friendSetKey(userA), this._friendSetKey(userB));
    } catch (err) {
      console.error(`Failed to invalidate friend sets for ${userA}/${userB}`, err);
    }
  }

  async addFriendship(userA, userB, initiator) {
    const client = await this.pool.connect();
    try {
      const [first_user, second_user] = userA < userB ? [userA, userB] : [userB, userA];
      await client.query(
        `INSERT INTO friendships(user_first_id, user_second_id, type, initiator)
        VALUES($1,$2,$3,$4)`,
        [first_user, second_user, 'pending', initiator],
      );
    } finally {
      client.release();
    }
  }

  async acceptFriendship(userA, userB) {
    const [first, second] = userA < userB ? [userA, userB] : [userB, userA];

    const client = await this.pool.connect();
    try {
      await client.query(
        `UPDATE friendships SET type = 'friends'
        WHERE user_first_id=$1 AND user_second_id=$2`,
        [first, second],
      );
    } finally {
      client.release();
    }
    await this._invalidateFriendSets(userA, userB);
  }

  /**
   * Creates (or confirms) a friendship directly as 'friends' — no
   * intermediate 'pending' row. Used by apps/invite-worker when
   * processing a friend_request invite_acceptances event: the pending
   * state for that flow already lived in invites/invite_acceptances, so
   * there was never a matching friendships row for acceptFriendship() to
   * update. This is an upsert (ON CONFLICT DO UPDATE) specifically so a
   * reprocessed worker event — e.g. after a crash between commit and
   * markAcceptanceProcessed — is a safe no-op instead of a duplicate-key
   * error.
   */
  async createFriendship(userA, userB, initiator = null) {
    const [first_user, second_user] = userA < userB ? [userA, userB] : [userB, userA];
    const client = await this.pool.connect();
    try {
      await client.query(
        `INSERT INTO friendships (user_first_id, user_second_id, type, initiator)
         VALUES ($1, $2, 'friends', $3)
         ON CONFLICT (user_first_id, user_second_id)
         DO UPDATE SET type = 'friends'`,
        [first_user, second_user, initiator],
      );
    } finally {
      client.release();
    }
    await this._invalidateFriendSets(userA, userB);
  }

  async removeFriendship(userA, userB) {
    const client = await this.pool.connect();
    try {
      const [first_user, second_user] = userA < userB ? [userA, userB] : [userB, userA];

      await client.query(
        `DELETE FROM friendships 
        WHERE user_first_id=$1 AND user_second_id=$2`,
        [first_user, second_user],
      );
    } finally {
      client.release();
    }
    await this._invalidateFriendSets(userA, userB);
  }

  async _fetchFriendIdsFromDb(userId) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT user_first_id, user_second_id FROM friendships
        WHERE (user_first_id = $1 OR user_second_id = $1) AND type='friends'`,
        [userId],
      );

      return rows.map((obj) => (obj.user_first_id === userId ? obj.user_second_id : obj.user_first_id));
    } finally {
      client.release();
    }
  }

  async fetchFriendIds(userId) {
    const key = this._friendSetKey(userId);

    try {
      if (await this.redis.exists(key)) {
        return await this.redis.smembers(key);
      }
    } catch (err) {
      console.error(`Redis lookup failed for ${key}, falling back to Postgres`, err);
    }

    const ids = await this._fetchFriendIdsFromDb(userId);
    await this._cacheFriendSet(userId, ids);
    return ids;
  }

  async getMutualFriends(userA, userB) {
    const keyA = this._friendSetKey(userA);
    const keyB = this._friendSetKey(userB);

    try {
      const [existsA, existsB] = await Promise.all([this.redis.exists(keyA), this.redis.exists(keyB)]);

      if (existsA && existsB) {
        return await this.redis.sinter(keyA, keyB);
      }
    } catch (err) {
      console.error('Redis lookup failed in getMutualFriends, falling back to Postgres', err);
    }

    const [friendA, friendB] = await Promise.all([this.fetchFriendIds(userA), this.fetchFriendIds(userB)]);
    const setB = new Set(friendB);
    return friendA.filter((id) => setB.has(id));
  }

  async getFriends(userId) {
    const ids = await this.fetchFriendIds(userId);
    if (ids.length === 0) return [];

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT id, username, avatar_url, last_active_at 
        FROM users
        WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
        [ids],
      );
      return rows;
      // Bug fix: the original success path never called client.release() —
      // only the catch did. Every successful call leaked a pool connection.
      // finally{} below now guarantees release on both paths.
    } catch (err) {
      console.error('Failed to fetch friends details from DB for uids', err);
      throw err; // was previously swallowed — caller got `undefined` on error
    } finally {
      client.release();
    }
  }

  async areFriends(userA, userB) {
    const client = await this.pool.connect();

    const [first, second] = userA < userB ? [userA, userB] : [userB, userA];
    try {
      const { rows } = await client.query(
        `
        SELECT 1 FROM friendships
        WHERE user_first_id = $1 AND user_second_id = $2 AND type = 'friends'
        LIMIT 1
        `,
        [first, second],
      );
      return rows.length > 0;
    } finally {
      client.release();
    }
  }

  async getRecentlyActiveFriends(userId, windowMs) {
    const ids = await this.fetchFriendIds(userId);
    if (ids.length === 0) return [];

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT id, username, avatar_url, last_active_at
         FROM users
         WHERE id = ANY($1::uuid[])
           AND deleted_at IS NULL
           AND last_active_at >= NOW() - ($2 || ' milliseconds')::interval`,
        [ids, windowMs],
      );
      return rows;
    } finally {
      client.release();
    }
  }

  async getPendingRequests(userId) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT user_first_id, user_second_id, initiator, created_at
         FROM friendships
         WHERE (user_first_id = $1 OR user_second_id = $1) AND type = 'pending'`,
        [userId],
      );
      return rows.map((row) => {
        const otherUserId = row.user_first_id === userId ? row.user_second_id : row.user_first_id;
        return {
          otherUserId,
          initiator: row.initiator,
          direction: row.initiator === userId ? 'outgoing' : 'incoming',
          createdAt: row.created_at,
        };
      });
    } finally {
      client.release();
    }
  }

  async getFriendshipStatus(userA, userB) {
    const [first, second] = userA < userB ? [userA, userB] : [userB, userA];
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT type, initiator FROM friendships
         WHERE user_first_id = $1 AND user_second_id = $2`,
        [first, second],
      );
      if (rows.length === 0) return null;
      return { status: rows[0].type, initiator: rows[0].initiator };
    } finally {
      client.release();
    }
  }
}
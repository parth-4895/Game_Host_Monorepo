// packages/data/postgres/PostgresUserRepo.js
//
// Convention: all public methods accept and return camelCase JS objects.
// This repo is the single place that translates between camelCase JS and
// snake_case Postgres column names.
//
// Caching strategy:
//   - profile lookups: `user_profile:{id}` (JSON, TTL 5 min)
//   - username -> id map: `username_to_id:{username}` (string, TTL 5 min)
//   - Invalidated on updateProfile, softDelete.

import { UserRepository } from '../interfaces/UserRepository.js';

// ---------------------------------------------------------------------------
// Repo-level typed errors (mirrors the pattern used in PostgresInviteRepo)
// ---------------------------------------------------------------------------
export class UserRepoNotFoundError extends Error {
  constructor(msg) { super(msg); this.name = 'UserRepoNotFoundError'; }
}
export class UserRepoConflictError extends Error {
  constructor(msg) { super(msg); this.name = 'UserRepoConflictError'; }
}

// ---------------------------------------------------------------------------
// Cache TTL (seconds)
// ---------------------------------------------------------------------------
const PROFILE_TTL = 300; // 5 minutes

// ---------------------------------------------------------------------------
// PostgresUserRepo
// ---------------------------------------------------------------------------

export class PostgresUserRepo extends UserRepository {
  /**
   * @param {import('pg').Pool} pool
   * @param {import('ioredis').Redis} redis
   */
  constructor(pool, redis) {
    super();
    this.pool  = pool;
    this.redis = redis;
  }

  // -- Private helpers -------------------------------------------------------

  /** Cache key for a user profile by id. */
  _profileKey(id) {
    return `user_profile:${id}`;
  }

  /** Cache key for the username -> id reverse lookup. */
  _usernameKey(username) {
    return `username_to_id:${username.toLowerCase()}`;
  }

  /**
   * Translate a raw Postgres row (snake_case) to a camelCase JS object.
   * Every read method passes rows through here so callers always see the
   * same shape regardless of the column naming in the schema.
   */
  _rowToUser(row) {
    if (!row) return null;
    return {
      id:                row.id,
      username:          row.username,
      email:             row.email              ?? null,
      displayName:       row.display_name       ?? row.username,
      avatarUrl:         row.avatar_url         ?? null,
      isGuest:           row.is_guest           ?? false,
      level:             row.level              ?? 0,
      equippedCosmetics: row.equipped_cosmetics ?? {},
      gameData:          row.game_data          ?? {},
      lastActiveAt:      row.last_active_at     ?? null,
      deletedAt:         row.deleted_at         ?? null,
      createdAt:         row.created_at,
      updatedAt:         row.updated_at,
    };
  }

  /** Write a user object to Redis (fire-and-forget; does not throw). */
  async _cacheUser(user) {
    try {
      const pipeline = this.redis.pipeline();
      pipeline.set(this._profileKey(user.id), JSON.stringify(user), 'EX', PROFILE_TTL);
      if (user.username) {
        pipeline.set(this._usernameKey(user.username), user.id, 'EX', PROFILE_TTL);
      }
      await pipeline.exec();
    } catch (err) {
      console.error(`[PostgresUserRepo] Redis cache write failed for user ${user.id}`, err);
    }
  }

  /** Invalidate all cache entries for a given user (by id and username). */
  async _invalidateCache(userId, username) {
    try {
      const pipeline = this.redis.pipeline();
      pipeline.del(this._profileKey(userId));
      if (username) pipeline.del(this._usernameKey(username));
      await pipeline.exec();
    } catch (err) {
      console.error(`[PostgresUserRepo] Redis cache invalidation failed for user ${userId}`, err);
    }
  }

  /** After a username change, drop the old username -> id reverse-lookup key. */
  async _invalidateStaleUsername(oldUsername, newUsername) {
    if (!oldUsername || oldUsername.toLowerCase() === newUsername?.toLowerCase()) return;
    try {
      await this.redis.del(this._usernameKey(oldUsername));
    } catch (err) {
      console.error(`[PostgresUserRepo] Redis invalidation failed for username ${oldUsername}`, err);
    }
  }

  /** Timestamp column -> unix ms (or null). */
  _toMs(value) {
    return value == null ? null : new Date(value).getTime();
  }

  // -- Interface methods -----------------------------------------------------

  /**
   * Find a user by their UUID.
   * Returns null when not found (does NOT throw).
   * Caches the result in Redis.
   */
  async findById(id) {
    // 1. Redis cache
    try {
      const cached = await this.redis.get(this._profileKey(id));
      if (cached) return JSON.parse(cached);
    } catch (err) {
      console.error(`[PostgresUserRepo] Redis read failed for user ${id}, falling back to DB`, err);
    }

    // 2. Postgres
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT * FROM users WHERE id = $1 AND deleted_at IS NULL`,
        [id]
      );
      const user = this._rowToUser(rows[0] ?? null);
      if (user) await this._cacheUser(user);
      return user;
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing findById', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Find a user by email address (case-insensitive).
   * Returns null when not found.
   */
  async findByEmail(email) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT * FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL`,
        [email]
      );
      const user = this._rowToUser(rows[0] ?? null);
      if (user) await this._cacheUser(user);
      return user;
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing findByEmail', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Find a user by their username (case-insensitive).
   * Returns null when not found.
   * Uses a Redis reverse-lookup key for fast path.
   */
  async findByUsername(username) {
    // 1. Redis reverse lookup: username -> id -> profile
    try {
      const cachedId = await this.redis.get(this._usernameKey(username));
      if (cachedId) {
        const cachedProfile = await this.redis.get(this._profileKey(cachedId));
        if (cachedProfile) return JSON.parse(cachedProfile);
      }
    } catch (err) {
      console.error('[PostgresUserRepo] Redis lookup failed in findByUsername, falling back to DB', err);
    }

    // 2. Postgres
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT * FROM users WHERE lower(username) = lower($1) AND deleted_at IS NULL`,
        [username]
      );
      const user = this._rowToUser(rows[0] ?? null);
      if (user) await this._cacheUser(user);
      return user;
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing findByUsername', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Create a guest account.
   * displayName is stored as both the username and display_name.
   */
  async createGuest(displayName) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `INSERT INTO users (username, display_name, is_guest)
         VALUES ($1, $2, true)
         RETURNING *`,
        [displayName, displayName]
      );
      const user = this._rowToUser(rows[0]);
      await this._cacheUser(user);
      return user;
    } catch (err) {
      if (err.code === '23505') {
        throw new UserRepoConflictError(`Username "${displayName}" is already taken`);
      }
      console.error('[PostgresUserRepo] Error executing createGuest', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Create (or upsert) a user from an OAuth provider profile.
   * profile shape: { id?, email, username, displayName, avatarUrl, oauthProvider, oauthProviderId }
   *
   * Pass `id` = the Supabase auth user id so users.id lines up with the id
   * authMiddleware puts on req.user. Omitted -> a random uuid is generated.
   *
   * Uses ON CONFLICT on email so re-authentication does not create duplicates.
   */
  async createFromOAuth(profile) {
    const {
      id              = null,
      email,
      username,
      displayName,
      avatarUrl       = null,
      oauthProvider   = null,
      oauthProviderId = null,
    } = profile;

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `INSERT INTO users (id, email, username, display_name, avatar_url, is_guest, oauth_provider, oauth_provider_id)
         VALUES (COALESCE($7::uuid, gen_random_uuid()), $1, $2, $3, $4, false, $5, $6)
         ON CONFLICT (email)
         DO UPDATE SET
           display_name      = EXCLUDED.display_name,
           avatar_url        = COALESCE(EXCLUDED.avatar_url, users.avatar_url),
           oauth_provider    = COALESCE(EXCLUDED.oauth_provider, users.oauth_provider),
           oauth_provider_id = COALESCE(EXCLUDED.oauth_provider_id, users.oauth_provider_id),
           updated_at        = now()
         RETURNING *`,
        [email, username, displayName, avatarUrl, oauthProvider, oauthProviderId, id]
      );
      const user = this._rowToUser(rows[0]);
      await this._cacheUser(user);
      return user;
    } catch (err) {
      if (err.code === '23505') {
        throw new UserRepoConflictError(`Username "${username}" is already taken`);
      }
      console.error('[PostgresUserRepo] Error executing createFromOAuth', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Update mutable profile fields for a user.
   * fields may contain any subset of: { username, displayName, avatarUrl, equippedCosmetics, gameData }
   *
   * Only supplied keys are written; omitted keys are left unchanged.
   * Returns the updated user object, or throws UserRepoNotFoundError.
   */
  async updateProfile(id, fields) {
    // camelCase -> snake_case mapping for permitted fields
    const colMap = {
      username:          'username',
      displayName:       'display_name',
      avatarUrl:         'avatar_url',
      equippedCosmetics: 'equipped_cosmetics',
      gameData:          'game_data',
    };

    const setClauses = [];
    const values     = [];

    for (const [camelKey, colName] of Object.entries(colMap)) {
      if (Object.prototype.hasOwnProperty.call(fields, camelKey)) {
        const val = fields[camelKey];
        values.push(
          typeof val === 'object' && val !== null ? JSON.stringify(val) : val
        );
        setClauses.push(`${colName} = $${values.length}`);
      }
    }

    if (setClauses.length === 0) {
      // Nothing to update -- return the current profile unchanged.
      return this.findById(id);
    }

    values.push(id); // placeholder for WHERE clause
    // The FROM subquery sees the pre-update row, so old_username is the value
    // before this change -- needed to bust its reverse-lookup cache key.
    const sql = `
      UPDATE users u
      SET ${setClauses.join(', ')}, updated_at = now()
      FROM (SELECT id, username AS old_username FROM users WHERE id = $${values.length}) old
      WHERE u.id = old.id AND u.deleted_at IS NULL
      RETURNING u.*, old.old_username
    `;

    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(sql, values);
      if (rows.length === 0) throw new UserRepoNotFoundError(`User ${id} not found`);

      const user = this._rowToUser(rows[0]);
      await this._invalidateStaleUsername(rows[0].old_username, user.username);
      await this._cacheUser(user);
      return user;
    } catch (err) {
      if (err.code === '23505') {
        throw new UserRepoConflictError(`Username "${fields.username}" is already taken`);
      }
      if (err instanceof UserRepoNotFoundError) throw err;
      console.error('[PostgresUserRepo] Error executing updateProfile', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Soft-delete a user by setting deleted_at = now().
   * Returns true if the row was found and deleted, false if already gone.
   * Invalidates all cache entries for the user.
   */
  async softDelete(id) {
    const client = await this.pool.connect();
    try {
      // Single statement: no window between the check and the update.
      const { rows } = await client.query(
        `UPDATE users SET deleted_at = now(), updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING username`,
        [id]
      );
      if (rows.length === 0) return false;

      await this._invalidateCache(id, rows[0].username);
      return true;
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing softDelete', err);
      throw err;
    } finally {
      client.release();
    }
  }

  // -- Extended / useful extras ----------------------------------------------

  /**
   * Touch last_active_at for a user without a full profile fetch.
   * Called on every authenticated request; intentionally lightweight
   * (no cache read, single indexed UPDATE).
   */
  async touchActivity(id) {
    try {
      await this.pool.query(
        `UPDATE users SET last_active_at = now() WHERE id = $1 AND deleted_at IS NULL`,
        [id]
      );
      // Bust the cached profile so the next findById reflects the new timestamp.
      await this.redis.del(this._profileKey(id));
    } catch (err) {
      // Non-fatal -- activity tracking should never break a request.
      console.error('[PostgresUserRepo] Error executing touchActivity', err);
    }
  }

  /**
   * Promote a guest account to a full account by attaching an email and credentials.
   * Returns the updated user.
   * Throws UserRepoConflictError if the email or username is already registered.
   */
  async convertGuestToFull(id, { email, username, displayName, avatarUrl = null }) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `UPDATE users u
         SET email        = $2,
             username     = $3,
             display_name = $4,
             avatar_url   = COALESCE($5, u.avatar_url),
             is_guest     = false,
             updated_at   = now()
         FROM (SELECT id, username AS old_username FROM users WHERE id = $1) old
         WHERE u.id = old.id AND u.deleted_at IS NULL
         RETURNING u.*, old.old_username`,
        [id, email, username, displayName, avatarUrl]
      );
      if (rows.length === 0) throw new UserRepoNotFoundError(`Guest user ${id} not found`);

      const user = this._rowToUser(rows[0]);
      await this._invalidateStaleUsername(rows[0].old_username, user.username);
      await this._cacheUser(user);
      return user;
    } catch (err) {
      if (err.code === '23505') {
        throw new UserRepoConflictError('Email or username already in use');
      }
      if (err instanceof UserRepoNotFoundError) throw err;
      console.error('[PostgresUserRepo] Error executing convertGuestToFull', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Fetch minimal public profiles for a batch of user IDs in one round-trip.
   * Used wherever a list of user cards needs to be rendered
   * (friend lists, circle member lists, leaderboard rows, etc.).
   *
   * Returns an array in the same order as ids; missing / deleted users are null.
   */
  async findManyByIds(ids) {
    if (!ids || ids.length === 0) return [];

    // 1. Attempt batch-read from Redis
    const keys = ids.map(id => this._profileKey(id));
    let cachedRaw;
    try {
      cachedRaw = await this.redis.mget(...keys);
    } catch (err) {
      console.error('[PostgresUserRepo] Redis mget failed in findManyByIds, falling back to DB', err);
      cachedRaw = ids.map(() => null);
    }

    const result     = new Array(ids.length).fill(null);
    const missing    = []; // indices whose cache was cold
    const missingIds = [];

    cachedRaw.forEach((raw, i) => {
      if (raw) {
        result[i] = JSON.parse(raw);
      } else {
        missing.push(i);
        missingIds.push(ids[i]);
      }
    });

    if (missingIds.length === 0) return result;

    // 2. Fetch uncached users from Postgres
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT * FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
        [missingIds]
      );

      // Build a map so we can fill result in the original order
      const byId = new Map(rows.map(r => [r.id, this._rowToUser(r)]));

      const cacheWrites = [];
      for (let k = 0; k < missing.length; k++) {
        const user = byId.get(missingIds[k]) ?? null;
        result[missing[k]] = user;
        if (user) cacheWrites.push(user);
      }

      // Write newly fetched profiles to Redis (fire-and-forget)
      if (cacheWrites.length > 0) {
        const pipeline = this.redis.pipeline();
        for (const u of cacheWrites) {
          pipeline.set(this._profileKey(u.id), JSON.stringify(u), 'EX', PROFILE_TTL);
        }
        pipeline.exec().catch(err =>
          console.error('[PostgresUserRepo] Redis pipeline failed in findManyByIds', err)
        );
      }

      return result;
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing findManyByIds', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Increment a user's level by amount (default 1).
   * Returns the new level value.
   */
  async incrementLevel(id, amount = 1) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `UPDATE users
         SET level = level + $2, updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING level`,
        [id, amount]
      );
      if (rows.length === 0) throw new UserRepoNotFoundError(`User ${id} not found`);

      // Bust the profile cache so the next findById reflects the new level.
      await this.redis.del(this._profileKey(id));
      return rows[0].level;
    } catch (err) {
      if (err instanceof UserRepoNotFoundError) throw err;
      console.error('[PostgresUserRepo] Error executing incrementLevel', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Check whether a username is available (not taken by any non-deleted user).
   * Returns true if available, false if taken.
   */
  async isUsernameAvailable(username) {
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT 1 FROM users
         WHERE lower(username) = lower($1) AND deleted_at IS NULL
         LIMIT 1`,
        [username]
      );
      return rows.length === 0;
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing isUsernameAvailable', err);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Search for users by a partial username match (case-insensitive).
   * limit defaults to 20, max 50.
   *
   * Useful for friend-search / invite autocomplete flows.
   */
  async searchByUsername(query, limit = 20) {
    const safeLimit = Math.min(limit, 50);
    // Escape LIKE wildcards so "%" or "_" in the query match literally.
    const escaped = query.replace(/[\\%_]/g, ch => `\\${ch}`);
    const client = await this.pool.connect();
    try {
      const { rows } = await client.query(
        `SELECT id, username, display_name, avatar_url, level
         FROM users
         WHERE lower(username) LIKE lower($1) AND deleted_at IS NULL
         ORDER BY username ASC
         LIMIT $2`,
        [`%${escaped}%`, safeLimit]
      );
      return rows.map(r => ({
        id:          r.id,
        username:    r.username,
        displayName: r.display_name ?? r.username,
        avatarUrl:   r.avatar_url   ?? null,
        level:       r.level        ?? 0,
      }));
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing searchByUsername', err);
      throw err;
    } finally {
      client.release();
    }
  }

  // -- Energy ----------------------------------------------------------------
  // Energy is deliberately NOT part of the cached profile: it changes with
  // time and on every spend, so it is always read straight from Postgres.

  /**
   * Read the raw energy fields for a user.
   * Timestamps are returned as unix ms. Returns null when the user is not found.
   * Shape: { current, max, rechargeRatePerMinute, lastEnergyUpdatedAt, nextRechargeAt }
   */
  async getEnergy(id) {
    try {
      const { rows } = await this.pool.query(
        `SELECT current_energy, max_energy, energy_recharge_rate_per_minute,
                last_energy_updated_at, next_recharge_at
         FROM users
         WHERE id = $1 AND deleted_at IS NULL`,
        [id]
      );
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        current:               r.current_energy,
        max:                   r.max_energy,
        rechargeRatePerMinute: Number(r.energy_recharge_rate_per_minute),
        lastEnergyUpdatedAt:   this._toMs(r.last_energy_updated_at),
        nextRechargeAt:        this._toMs(r.next_recharge_at),
      };
    } catch (err) {
      console.error('[PostgresUserRepo] Error executing getEnergy', err);
      throw err;
    }
  }

  /**
   * Persist a recalculated energy state. Timestamps are unix ms (or null).
   * Throws UserRepoNotFoundError if the user does not exist.
   */
  async updateEnergy(id, { current, lastEnergyUpdatedAt, nextRechargeAt }) {
    try {
      const { rowCount } = await this.pool.query(
        `UPDATE users
         SET current_energy         = $2,
             last_energy_updated_at = to_timestamp($3::double precision / 1000),
             next_recharge_at       = to_timestamp($4::double precision / 1000)
         WHERE id = $1 AND deleted_at IS NULL`,
        [id, current, lastEnergyUpdatedAt, nextRechargeAt]
      );
      if (rowCount === 0) throw new UserRepoNotFoundError(`User ${id} not found`);
    } catch (err) {
      if (err instanceof UserRepoNotFoundError) throw err;
      console.error('[PostgresUserRepo] Error executing updateEnergy', err);
      throw err;
    }
  }
}

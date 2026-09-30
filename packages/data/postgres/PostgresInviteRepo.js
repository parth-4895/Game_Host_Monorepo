// packages/data/postgres/PostgresInviteRepo.js
//
// Convention: all public methods accept and return camelCase JS objects.
// The repo is the single place that translates between camelCase JS and
// snake_case Postgres column names.

// ---------------------------------------------------------------------------
// Repo-level guard errors.
// InviteService catches these and re-throws typed InviteErrors so the router
// gets the right HTTP status codes.
// ---------------------------------------------------------------------------
export class RepoNotFoundError extends Error {
  constructor(msg) { super(msg); this.name = 'RepoNotFoundError'; }
}
export class RepoForbiddenError extends Error {
  constructor(msg) { super(msg); this.name = 'RepoForbiddenError'; }
}
export class RepoBusinessRuleError extends Error {
  constructor(msg) { super(msg); this.name = 'RepoBusinessRuleError'; }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** URL-safe alphanumeric short code (no ambiguous chars 0/O, 1/I/l). */
function generateShortCode(length = 8) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

// ---------------------------------------------------------------------------
// PostgresInviteRepo
// ---------------------------------------------------------------------------

export class PostgresInviteRepo {
  constructor(pool){
    this.pool=pool;
  }

  // ── Private ──────────────────────────────────────────────────────────────

  /**
   * Translate a raw Postgres row (snake_case) to a camelCase JS object.
   * Every read method passes rows through here so callers always see the
   * same shape regardless of column naming in the schema.
   */
  _rowToInvite(row) {
    if (!row) return null;
    return {
      id:            row.id,
      code:          row.code,
      type:          row.type,
      creatorUserId: row.creator_user_id,
      targetUserId:  row.target_user_id,
      circleId:      row.circle_id,
      gameId:        row.game_id,
      roomCode:      row.room_code,       // requires migration 003
      maxUses:       row.max_uses,
      usedCount:     row.used_count,
      expiresAt:     row.expires_at,
      status:        row.status,
      createdAt:     row.created_at,
      updatedAt:     row.updated_at,
    };
  }

  // ── Write ─────────────────────────────────────────────────────────────────

  /**
   * Create a new invite row.
   * Accepts camelCase fields from InviteService; translates to snake_case for SQL.
   *
   * NOTE: room_code column requires migration 003_add_room_code_to_invites.sql.
   */
  async create({
    type,
    creatorUserId,
    targetUserId,
    maxUses,
    expiresAt,
    circleId  = null,
    gameId    = null,
    roomCode  = null,
  }) {
    const code = generateShortCode();
    const result = await this.pool.query(
      `INSERT INTO invites
         (code, type, creator_user_id, target_user_id, circle_id, game_id, room_code, max_uses, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [code, type, creatorUserId, targetUserId, circleId, gameId, roomCode, maxUses, expiresAt],
    );
    return this._rowToInvite(result.rows[0]);
  }

  /**
   * Atomically accept an invite:
   *   1. Increment used_count on the invite row.
   *   2. Insert an invite_acceptances record.
   *
   * NOTE: InviteService.acceptInvite does its own business-rule validation
   * (status, limits, room state) and then calls inviteRepo.recordUse instead
   * of this method. acceptInvite here is available for direct repo-level usage
   * where the caller wants a single transactional write.
   */
  async acceptInvite(inviteCode, acceptedByUserId) {
    const invite = await this.getByCode(inviteCode);   // camelCase via _rowToInvite
    if (!invite) {
      throw new RepoNotFoundError('Invite not found');
    }

    if (invite.targetUserId && invite.targetUserId !== acceptedByUserId) {
      throw new RepoForbiddenError('Invite not for you');
    }

    if (
      invite.status !== 'active' ||
      (invite.expiresAt && new Date(invite.expiresAt) < new Date())
    ) {
      throw new RepoBusinessRuleError('Invite is no longer valid');
    }

    const claimToken = generateShortCode();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const updateResult = await client.query(
        `UPDATE invites
         SET used_count = used_count + 1
         WHERE code = $1
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > NOW())
           AND used_count < max_uses
         RETURNING id, type, creator_user_id, target_user_id`,
        [inviteCode],
      );

      if (updateResult.rows.length === 0) {
        throw new RepoBusinessRuleError('Invite is no longer valid');
      }
 
      const invite = updateResult.rows[0];
 
      if (invite.target_user_id && invite.target_user_id !== acceptedByUserId) {
        throw new RepoForbiddenError('Invite not for you');
      }

      const result = await client.query(
        `INSERT INTO invite_acceptances (invite_id, claimed_by, claim_token, status, accepted_at)
         VALUES ($1, $2, $3, 'pending', NOW())
         RETURNING id`,
        [invite.id, acceptedByUserId, claimToken],
      );

      await client.query('COMMIT');
      return { accepted: true, acceptance: result.rows[0] };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;   // rethrow — callers must see the real error
    } finally {
      client.release();
    }
  }

  async declineInvite(inviteCode, decliningUserId) {
    const invite = await this.getByCode(inviteCode);
    if (!invite) {
      throw new RepoNotFoundError('Invite not found');
    }

    if (invite.targetUserId && invite.targetUserId !== decliningUserId) {
      throw new RepoForbiddenError('This invite is not for you');
    }

    if (
      invite.status !== 'active' ||
      (invite.expiresAt && new Date(invite.expiresAt) < new Date())
    ) {
      throw new RepoBusinessRuleError('Invite is no longer valid');
    }

    if (invite.type === 'public_invite') {
      throw new RepoBusinessRuleError('Public invites cannot be declined by individuals');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
      `UPDATE invites
       SET status = 'declined', updated_at = NOW()
       WHERE id = $1`,
      [invite.id]
      );

      // Audit trail — decline event in invite_acceptances.
      await client.query(
        `INSERT INTO invite_acceptances (invite_id, claimed_by, claim_token, status, processed_at)
         VALUES ($1, $2, NULL, 'declined', NOW())`,
        [invite.id, decliningUserId],
      );

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
    throw error;                       // rethrow to caller
    } finally {
      client.release();
    }

    return { declined: true, inviteCode };
  }

  /**
   * Atomically increment used_count, gated by expiry and max_uses.
   * Returns { usesRemaining } on success; throws RepoBusinessRuleError if
   * the invite is exhausted or expired (covers the race between read and write).
   *
   * Called by InviteService.acceptInvite as its authoritative write step.
   */
  async recordUse(code) {
    const res = await this.pool.query(
      `UPDATE invites
       SET used_count = used_count + 1
       WHERE code = $1
         AND (expires_at IS NULL OR expires_at > NOW())
         AND used_count < max_uses
       RETURNING used_count, max_uses`,
      [code],
    );

    if (res.rows.length === 0) {
      // The invite expired or was fully claimed between the service's getByCode
      // check and this write — genuine race condition, not a bug.
      throw new RepoBusinessRuleError('INVITE_NO_LONGER_VALID');
    }

    const row = res.rows[0];
    return { usesRemaining: row.max_uses - row.used_count };
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  async getByCode(code) {
    const res = await this.pool.query(
      `SELECT * FROM invites WHERE code = $1`,
      [code],
    );
    return this._rowToInvite(res.rows[0] ?? null);
  }

  /** Returns all invites sent or received by userId, normalised to camelCase. */
  async fetchAll(userId) {
    const res = await this.pool.query(
      `SELECT * FROM invites WHERE creator_user_id = $1 OR target_user_id = $1`,
      [userId],
    );
    return res.rows.map(row => this._rowToInvite(row));
  }

  // ── Background jobs ───────────────────────────────────────────────────────

  async getPendingAcceptanceEvents(limit) {
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `SELECT ia.*,
                i.code             AS invite_code,
                i.type             AS invite_type,
                i.creator_user_id  AS invite_creator_id,
                i.target_user_id   AS invite_target_id,
                i.circle_id        AS invite_circle_id,
                i.game_id          AS invite_game_id,
                i.room_code        AS invite_room_code
         FROM invite_acceptances ia
         JOIN invites i ON i.id = ia.invite_id
         WHERE ia.status = 'pending'
           AND ia.processed_at IS NULL
         ORDER BY ia.accepted_at
         LIMIT $1
         FOR UPDATE OF ia SKIP LOCKED`,
        [limit],
      );
      return result.rows;
    } finally {
      client.release();
    }
  }

  /**
   * The invite-worker's step: claims up to `limit` pending acceptances (oldest first) and runs
   * `handle(event)` for each while holding their row locks, so parallel workers never take the
   * same rows (SKIP LOCKED only holds inside a transaction). Each row ends `processed`, or
   * `failed` when handle throws an error with `permanent: true`; any other error rolls the batch
   * back so it is retried (handlers must be safe to run twice).
   * event: invite_acceptances row + invite_code, invite_type, invite_creator_id,
   *        invite_target_id, invite_circle_id, invite_game_id, invite_room_code
   * → { processed, failed }
   */
  async processPendingAcceptances(limit, handle) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT ia.*,
                i.code             AS invite_code,
                i.type             AS invite_type,
                i.creator_user_id  AS invite_creator_id,
                i.target_user_id   AS invite_target_id,
                i.circle_id        AS invite_circle_id,
                i.game_id          AS invite_game_id,
                i.room_code        AS invite_room_code
         FROM invite_acceptances ia
         JOIN invites i ON i.id = ia.invite_id
         WHERE ia.status = 'pending'
           AND ia.processed_at IS NULL
         ORDER BY ia.accepted_at
         LIMIT $1
         FOR UPDATE OF ia SKIP LOCKED`,
        [limit],
      );
      const counts = { processed: 0, failed: 0 };
      for (const event of rows) {
        let status = 'processed';
        try {
          await handle(event);
        } catch (error) {
          if (!error?.permanent) throw error;
          status = 'failed';
          console.error(`[PostgresInviteRepo] acceptance ${event.id} failed: ${error.message}`);
        }
        await client.query(
          `UPDATE invite_acceptances SET status = $2, processed_at = NOW() WHERE id = $1`,
          [event.id, status],
        );
        counts[status]++;
      }
      await client.query('COMMIT');
      return counts;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async markAcceptanceProcessed(acceptanceId) {
    await this.pool.query(
      `UPDATE invite_acceptances
       SET status = 'processed', processed_at = NOW()
       WHERE id = $1 AND status = 'pending'`,
      [acceptanceId],
    );
  }

  async markAcceptanceFailed(acceptanceId, reason) {
    await this.pool.query(
      `UPDATE invite_acceptances
       SET status = 'failed', processed_at = NOW()
       WHERE id = $1 AND status = 'pending'`,
      [acceptanceId],
    );
    console.error(`[PostgresInviteRepo] acceptance ${acceptanceId} marked failed: ${reason}`);
  }

  async expireOldInvites() {
    const res = await this.pool.query(
      `UPDATE invites
       SET status = 'expired'
       WHERE status = 'active' AND expires_at < NOW()`,
    );
    return res.rowCount;
  }
}
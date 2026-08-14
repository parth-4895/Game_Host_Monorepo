const {InviteRepository} = require("../interfaces/InviteRepository");

export class PostgresInviteRepo extends InviteRepository{
  constructor(pool){
    super();
    this.pool=pool;
  }

  async createInvite(inviteData){
    const { type, creator_user_id, target_user_id, max_uses, expires_at, circle_id, game_id } = inviteData;
    
    const code = generateShortCode();

    const result  = await this.pool.query(
      `INSERT INTO invites (code, type, creator_user_id, target_user_id, circle_id, game_id, max_uses, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *`,
      [code, type, creator_user_id, target_user_id, circle_id, game_id, max_uses, expires_at]
    );
    
    return {
      code: result.rows[0].code,
      type: result.rows[0].type,
      creator_user_id: result.rows[0].creator_user_id,
      target_user_id: result.rows[0].target_user_id,
      circle_id: result.rows[0].circle_id,
      game_id: result.rows[0].game_id,
      max_uses: result.rows[0].max_uses,
      used_count: result.rows[0].used_count,
      expires_at: result.rows[0].expires_at,
      status: result.rows[0].status,
      created_at: result.rows[0].created_at
    };
  }

  async acceptInvite(inviteCode, acceptedByUserId){
    const invite = this.getByCode(inviteCode);
    if(!invite){
      throw new NotFoundError('Invite not found');
    }

    if(invite.target_user_id&& invite.target_user_id!==acceptedByUserId){
      return new ForbiddenError("Invite not for you");
    }

    if (invite.status !== 'active' || (invite.expiresAt && new Date(invite.expiresAt) < new Date())) {
      throw new BusinessRuleError('Invite is no longer valid');
    }

    const claim_token = generateShortCode();

    const client = await this.pool.connect();
    try {
      await client.query(`BEGIN`);
      await client.query(
        `UPDATE invites
        SET used_count=used_count+1
        WHERE id=$1`,
        [inviteCode]
      );
      const result = await client.query(
        `INSERT INTO invite_acceptances(invite_id, claimed_by, claim_token)
        VALUES ($1,$2,$3)
        RETURNING *`,
        [inviteCode, acceptedByUserId, claim_token]
      );
      await client.query(`COMMIT`);
    } catch (error) {
      await client.query('ROLLBACK');
    console.error('Transaction failed:', error);
  } finally {
    client.release();
    }
 }

 async declineInvite(inviteCode, decliningUserId) {
  // 1. Fetch invite
  const invite = await this.getByCode(inviteCode);
  if (!invite) {
    throw new NotFoundError('Invite not found');
  }

  // 2. Authorisation
  if (invite.target_user_id && invite.target_user_id !== decliningUserId) {
    throw new ForbiddenError('This invite is not for you');
  }

  // 3. State check (use snake_case)
  if (invite.status !== 'active' || (invite.expires_at && new Date(invite.expires_at) < new Date())) {
    throw new BusinessRuleError('Invite is no longer valid');
  }

  // 4. Public invites cannot be declined by a recipient
  if (invite.type === 'public_invite') {
    throw new BusinessRuleError('Public invites cannot be declined by individuals');
  }

  // 5. Perform the decline atomically
  const client = await this.pool.connect();
  try {
    await client.query('BEGIN');

    // Update invite status to 'declined'
    await client.query(
      `UPDATE invites
       SET status = 'declined', updated_at = NOW()
       WHERE id = $1`,
      [invite.id]
    );

    // Optionally insert a decline event into invite_acceptances for audit
    // (status 'declined', processed_at = NOW() – no side effects needed)
    await client.query(
      `INSERT INTO invite_acceptances (invite_id, claimed_by, claim_token, status, processed_at)
       VALUES ($1, $2, NULL, 'declined', NOW())`,
      [invite.id, decliningUserId]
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

  async getPendingAcceptanceEvents(limit){
    const client  = await this.pool.connect();
    try {
      const result  = await client.query(
        `SELECT ia.*, i.code AS invite_code, i.type AS invite_type, i.creator_user_id AS invite_creator_id
        FROM invite_acceptances ia
        JOIN invites i ON i.id = ia.invite_id
        WHERE ia.status= 'pending' AND ia.processed_at IS NULL
        ORDER BY ia.accepted_at
        LIMIT $1
        FOR UPDATE OF ia SKIP LOCKED`,
        [limit]
      );
      return result.rows;

    }finally{
      client.release();
    }
  }
  
  async markAcceptanceProcessed(acceptanceId){
    await this.pool.query(
      `UPDATE invite_acceptances 
      SET status='processed', processed_at= NOW()
      WHERE id=$1 AND status='pending'`,
      [acceptanceId]
    );
  }

  async getByCode(code){
    const res = await this.pool.query(`SELECT * FROM invites WHERE code = $1`, [code]);
    return res.rows[0] || null;
  }

  async expireOldInvites(){
    const res = await this.pool.query(
      `UPDATE invites
       SET status = 'expired'
       WHERE status = 'active' AND expires_at < NOW()`
    );
    return res.rowCount;
  }
}
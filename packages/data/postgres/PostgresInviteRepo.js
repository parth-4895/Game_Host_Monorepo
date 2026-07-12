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
      SET status='processed, processed_at= NOW()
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
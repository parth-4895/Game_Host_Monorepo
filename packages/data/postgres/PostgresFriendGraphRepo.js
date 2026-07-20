const {FriendGraphRepository} = require('../interfaces/FriendGraphRepository.js')

export class PostgresFriendGraphRepo extends FriendGraphRepository {
  constructor(pool, redis){
    super();
    this.pool = pool;
    this.redis =redis;
  }

 _friendSetKey(userId){
    return `friend_set:${userId}`;
  }

  async _cacheFriendSet(userId, ids){
    if(!ids|| ids.length===0) return;
    const key = this._friendSetKey(userId);

    try{await Promise.all(
      [this.redis.sadd(key, ...ids),
      this.redis.expire(key, 86400)]
    );
  }catch (err) {
      console.error(`Failed to cache friend set for ${userId}`, err);
    }
  }

  async addFriendship(userA, userB,initiator){
    const client = await this.pool.connect();
    try{
      const [first_user, second_user] = userA < userB ? [userA, userB] : [userB, userA];
      await client.query(
        `INSERT INTO friendships(user_first_id, user_second_id, type,initiator)
        VALUES($1,$2,$3,$4)`,
        [first_user, second_user,'pending',initiator]
        );
    }finally{
    client.release();
  }
  }

  async acceptFriendship(userA, userB){
    const keyA = this._friendSetKey(userA);
    const keyB = this._friendSetKey(userB);

    const [first,second] = userA<userB? [userA,userB]:[userB,userA];

    const client = await this.pool.connect();
    try{
      await client.query(
        `UPDATE friendships SET type = 'friends'
        WHERE user_first_id=$1 AND user_second_id=$2`,
        [first,second]
      );

      await Promise.all([
        this.redis.sadd(keyA, userB),
        this.redis.sadd(keyB,userA)
      ]);

    }finally{
      client.release();
    }
  }

  async removeFriendship(userA, userB){
    const client = await this.pool.connect();
    try{
      const [first_user, second_user] = userA < userB ? [userA, userB] : [userB, userA];

      await client.query(
        `DELETE FROM friendships 
        WHERE user_first_id=$1 AND user_second_id=$2`,
        [first_user, second_user]
      );

      await Promise.all(
        [this.redis.srem(this._friendSetKey(userA), userB),
        this.redis.srem(this._friendSetKey(userB), userA)]
      );
     
    }finally{
    client.release();
  }
  }

  async _fetchFriendIdsFromDb(userId){
    const client = await this.pool.connect();
    try{
     const {rows} = await client.query(
      `SELECT user_first_id, user_second_id FROM friendships
      WHERE (user_first_id = $1 OR user_second_id = $1) AND type='friends'`,
      [userId]
     );

     const ids = rows.map(obj=>obj.user_first_id===userId? obj.user_second_id:obj.user_first_id);

     return ids;
    }
    finally{
      client.release();
    }
  }

  async fetchFriendIds(userId){
    const key = this._friendSetKey(userId);
    
    try{
      if(await this.redis.exists(key)){
        return await this.redis.smembers(key);
      }
    }catch(err){
      console.error(`Redis lookup failed for ${key}, falling back to Postgres`, err);
    }

      const result = await this._fetchFriendIdsFromDb(userId);
      return result;
    
  }

  async getMutualFriends(userA, userB){
    const keyA = this._friendSetKey(userA);
    const keyB = this._friendSetKey(userB);

    try{
      const [existsA, existsB]= await Promise.all(
        [
          this.redis.exists(keyA),
          this.redis.exists(keyB)
        ]
      );

      if(existsA && existsB){
        return await this.redis.sinter(keyA, keyB);
      }
    }catch(err){
      console.error('Redis lookup failed in getMutualFriends, falling back to Postgres', err);
    }

    const [friendA, friendB] = await Promise.all([
      this.fetchFriendIds(userA),
      this.fetchFriendIds(userB)
    ]);

    const setB = new Set(friendB);

    return friendA.filter((id)=> setB.has(id));

  }


// USERS Schema definition used here 
  async getFriends(userId){
    const ids = await this.fetchFriendIds(userId);
    if(ids.length === 0) return[];

    const client = await this.pool.connect();

    try{const {rows} = await client.query(
      `SELECT id, username, avatar_url, last_active_at 
      FROM users
      WHERE id = ANY($1::uuid[])`,
      [ids]
    );
    return rows;
  }catch(err){
     console.error('Failed to fetch friends details from DB for uids' , err);
     client.release();
  }
  }

  async areFriends(userA, userB){
    const client = await this.pool.connect();

    const [first, second] = userA < userB ? [userA, userB] : [userB, userA];
    try {
      const {rows} = await client.query(
        `
        SELECT 1 FROM friendships
        WHERE user_first_id = $1 AND user_second_id = $2 AND type = 'friends'
        LIMIT 1
        `,
        [first,second]
      );
      return rows.length>0;
    }finally{
      client.release();
    }
  }

  async getRecentlyActiveFriends(userId, windowMs){
    const ids = await this.fetchFriendIds(userId);
    if(ids.length===0) return [];

    const client = await this.pool.connect();

    try{
      const { rows } = await client.query(
        `SELECT id, username, avatar_url, last_active_at
         FROM users
         WHERE id = ANY($1::uuid[])
           AND last_active_at >= NOW() - ($2 || ' milliseconds')::interval`,
        [ids, windowMs]
      );
      return rows;
    } finally {
      client.release();
    }
  }
}
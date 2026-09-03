import { GamePopularityRepository } from "../interfaces/GamePopularityRepository.js";

export class RedisGamePopularityRepo extends GamePopularityRepository{
  constructor(redis){
    super();
    this.redis=redis;
  }
  

  //----------------------------------------WRITE OPS-----------------------------------------
  async recordSessionStart(gameId, userId, regionCode ){
    const pipeline = this.redis.pipeline();
    pipeline.hincrby(`stats:${gameId}`, "totalSessions", 1);
    pipeline.hincrby(`stats:${gameId}:region:${regionCode}`, "totalSessions", 1);
    await pipeline.exec();

    this.recordUniquePlayer(gameId, regionCode, userId);
  }
  async recordSessionEnd(gameId, userId, regionCode, durationMs, completed){
    const pipeline = this.redis.pipeline();
    pipeline.hincrby(`stats:${gameId}`, "totalDurationMs", durationMs);
    pipeline.hincrby(`stats:${gameId}:region:${regionCode}`, "totalDurationMs", durationMs);

    if(completed){
      pipeline.hincrby(`stats:${gameId}`, completedSessions, 1);
      pipeline.hincrby(`stats:${gameId}:region:${regionCode}`, completedSessions, 1);
    }

    await pipeline.exec();
  }

  //----------------------------------------READ OPS------------------------------------------
  
  //----------------------------------------STATS------------------------------------------
  async getCumulativeStats(gameId, regionCode=null){
    const key = regionCode? `stats:${gameId}:region:${regionCode}`:`stats:${gameId}`;
    const raw = this.redis.hgetall(key);

    const totalSessions = Number(raw.totalSessions ??0);
    const totalDurationMs = Number(raw.totalDurationMs ??0);
    const completedSessions = Number(raw.completedSessions ??0);

    return{
      totalSessions,
      avgSessionDurationMs: totalSessions>0? totalDurationMs/totalSessions:0,
      completionRate: totalSessions>0? completedSessions/totalSessions:0
    };
  }

  async recordRolling30DayCount(gameId, sessionId, timestamp = Date.now()){
    const key = `sessions:30d:${gameId}`;
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

  const pipeline = this.redis.pipeline();
  pipeline.zadd(key, timestamp, sessionId);
  // Trim anything older than the window on every write —
  // keeps the structure self-cleaning, no separate sweep job needed
  pipeline.zremrangebyscore(key, '-inf', timestamp - THIRTY_DAYS_MS);
  await pipeline.exec();
  }

  async getRolling30DayCount(gameId) {
  const key = `sessions:30d:${gameId}`;
  const cutoff = Date.now() - (30 * 24 * 60 * 60 * 1000);
  // Trim on read too — covers games with no recent writes to trigger cleanup
  await this.redis.zremrangebyscore(key, '-inf', cutoff);
  return this.redis.zcard(key);
}

  
  async getTrending(scope, limit, region){
    const days= 7;
    const keys=[];
    const weights=[];

    for(let i=0; i<days; i++){
      const date = getDateNDaysAgo(i);
      keys.push(`trending:${region}:d:${date}`);
      weights.push(Math.pow(0.8,i));
    }

    const tempKey = `trending:${region}:computed`;
    await this.redis.zunionstore(tempKey, keys, {weights, aggregate:"SUM"});
    await this.redis.expire(tempKey, 300);

    return this.redis.zrevrange(tempKey, 0, limit-1, 'WITHSCORES');
  }

  async getTrending(scope,limit){
    const days= 7;
    const keys=[];
    const weights=[];

    for(let i=0; i<days; i++){
      const date = getDateNDaysAgo(i);
      keys.push(`trending:d:${date}`);
      weights.push(Math.pow(0.8,i));
    }

    const tempKey = `trending_computed`;
    await this.redis.zunionstore(tempKey, keys, {weights, aggregate:"SUM"});
    await this.redis.expire(tempKey, 300);

    return this.redis.zrevrange(tempKey, 0, limit-1, 'WITHSCORES');
  }

  getDateNDaysAgo(N){
    const date = new Date();
    date.setDate(date.getDate-days);
    return date;
  }

  async markPlayerActive(gameId, frameId){
    const key =`active:heartbeat:${gameId}`;
    const result=await this.redis.sadd(key, frameId);
    return result;
  }

  async markPlayerInactive(gameId, frameId){
    const key= `active:players:${gameId}`;
    const result = this.redis.srem(key,frameId);
    return result;
  }

  async heartbeatPlayerActive(gameId, frameId, ttlMs=3000){
    const key= `active:heartbeat:${gameId}`;
    const expireAt = Date.now()+ ttlMs;
    await this.redis.zadd(key, expireAt, frameId);
  }

  async markPlayerLeftImmediately(gameId, frameId){
    const key = `active:heartbeat:${gameId}`;
    await this.redis.zrem(key, frameId);
  }

  async getActivePlayersMultiplayer(gameId){
    const key=`active:players:${gameId}`;
    const players=await this.redis.scard(key);
    return players;
  }

  async getActivePlayersSingleplayer(gameId){
    const key=`active:heartbeat:${gameId}`;
    const now= Date.now();
    const players=await this.redis.zcount(key, now, "+inf");
    return players;
  }

  async getActivePlayersAsync(gameId){
    return 0;
  }

  async getActivePlayersBatchMultiplayer(gameIds){
    const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>pipeline.scard(`active:players:${id}`));
    const results=await pipeline.execute();
    return new Map(gameIds.map((id,i)=>(id,results[i][1])));
  }

  async getActivePlayersBatchSingleplayer(gameIds){
    const now=Date.now();
    const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>pipeline.zcount(`active:heartbeat:${id}`, now, "+inf"));
    const results=await pipeline.execute();
    return new Map(gameIds.map((id,i)=>(id,results[i][1])));
  }


  async recordUniquePlayer(gameId, regionCode, userId){
    const globalKey =  `uniq:${gameId}`;
    const regionKey = `uniq:${gameId}:region:${regionCode}`;

    const pipeline = this.redis.pipeline();
    pipeline.pfadd(globalKey, userId);
    pipeline.pfadd(regionKey, userId);
    await pipeline.exec();
  }

  async getUniquePlayers(gameId, regionCode=null){
    const key = regionCode? `uniq:${gameId}:region:${regionCode}` : `uniq:${gameId}`;

    return this.redis.pfcount(key);
  }

  async getUniquePlayersBatch(gameIds, regionCode=null){
    if(regionCode!==null)
    {const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>(pipeline.pfcount(`uniq:${id}:region:${regionCode}`)));
    const result = await pipeline.exec();}
    else{
      const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>(pipeline.pfcount(`uniq:${id}`)));
    const result = await pipeline.exec();
    }

    return new Map(gameIds.map((id, i)=> [id, result[i][1]]));
  }
}
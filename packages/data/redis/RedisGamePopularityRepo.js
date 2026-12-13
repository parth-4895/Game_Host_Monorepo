import { GamePopularityRepository } from "../interfaces/GamePopularityRepository.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const TRENDING_DAYS = 7;
const TRENDING_DECAY = 0.8;
// Daily buckets only need to live as long as the read window looks back.
export const TRENDING_BUCKET_TTL_SEC = (TRENDING_DAYS + 1) * 24 * 60 * 60;

/** UTC calendar day, e.g. '2026-09-29'. */
export function dayStamp(date) {
  return new Date(date).toISOString().slice(0, 10);
}

/**
 * Key for one day's trending bucket. Writers (analytics-worker TrendingScorer)
 * and readers (getTrending) must agree on this, hence one exported helper.
 * scope: 'global' | regionCode
 */
export function trendingKey(scope, date) {
  return scope === "global"
    ? `trending:d:${dayStamp(date)}`
    : `trending:${scope}:d:${dayStamp(date)}`;
}

export class RedisGamePopularityRepo extends GamePopularityRepository{
  constructor(redis){
    super();
    this.redis=redis;
  }

  // Write methods accept an optional `multi`. When given, commands are queued
  // on it and the caller execs (so the writes commit atomically with a stream
  // consumer's dedupe marker). When omitted, the method runs its own pipeline.
  async _run(multi, queue){
    const p = multi ?? this.redis.pipeline();
    queue(p);
    if(!multi) await p.exec();
  }

  //----------------------------------------WRITE OPS-----------------------------------------
  async recordSessionStart(gameId, userId, regionCode, multi = null){
    await this._run(multi, (p)=>{
      p.hincrby(`stats:${gameId}`, "totalSessions", 1);
      p.pfadd(`uniq:${gameId}`, userId);
      if(regionCode){
        p.hincrby(`stats:${gameId}:region:${regionCode}`, "totalSessions", 1);
        p.pfadd(`uniq:${gameId}:region:${regionCode}`, userId);
      }
    });
  }

  async recordSessionEnd(gameId, userId, regionCode, durationMs, completed, multi = null){
    await this._run(multi, (p)=>{
      p.hincrby(`stats:${gameId}`, "totalDurationMs", durationMs);
      if(completed) p.hincrby(`stats:${gameId}`, "completedSessions", 1);
      if(regionCode){
        p.hincrby(`stats:${gameId}:region:${regionCode}`, "totalDurationMs", durationMs);
        if(completed) p.hincrby(`stats:${gameId}:region:${regionCode}`, "completedSessions", 1);
      }
    });
  }

  //----------------------------------------STATS------------------------------------------
  async getCumulativeStats(gameId, regionCode=null){
    const key = regionCode? `stats:${gameId}:region:${regionCode}`:`stats:${gameId}`;
    const raw = await this.redis.hgetall(key);

    const totalSessions = Number(raw.totalSessions ??0);
    const totalDurationMs = Number(raw.totalDurationMs ??0);
    const completedSessions = Number(raw.completedSessions ??0);

    return{
      totalSessions,
      avgSessionDurationMs: totalSessions>0? totalDurationMs/totalSessions:0,
      completionRate: totalSessions>0? completedSessions/totalSessions:0
    };
  }

  async recordRolling30DayCount(gameId, sessionId, timestamp = Date.now(), multi = null){
    const key = `sessions:30d:${gameId}`;
    await this._run(multi, (p)=>{
      p.zadd(key, timestamp, sessionId);
      // Trim anything older than the window on every write —
      // keeps the structure self-cleaning, no separate sweep job needed
      p.zremrangebyscore(key, '-inf', timestamp - 30 * DAY_MS);
    });
  }

  async getRolling30DayCount(gameId) {
    const key = `sessions:30d:${gameId}`;
    const cutoff = Date.now() - 30 * DAY_MS;
    // Trim on read too — covers games with no recent writes to trigger cleanup
    await this.redis.zremrangebyscore(key, '-inf', cutoff);
    return this.redis.zcard(key);
  }

  //----------------------------------------TRENDING------------------------------------------
  // One sorted set per day; decay is applied at read time by weighting
  // day i back by 0.8^i, so writes stay a plain ZINCRBY.
  // scope: 'global' | regionCode → Array<{ gameId, trendingScore }>, best first
  async getTrending(scope = "global", limit = 20){
    const keys=[];
    const weights=[];
    for(let i=0; i<TRENDING_DAYS; i++){
      keys.push(trendingKey(scope, Date.now() - i * DAY_MS));
      weights.push(Math.pow(TRENDING_DECAY, i));
    }

    const tempKey = `trending:${scope}:computed`;
    await this.redis.zunionstore(tempKey, keys.length, ...keys, "WEIGHTS", ...weights, "AGGREGATE", "SUM");
    await this.redis.expire(tempKey, 300);

    const flat = await this.redis.zrevrange(tempKey, 0, limit-1, 'WITHSCORES');
    const result = [];
    for(let i=0; i<flat.length; i+=2){
      result.push({ gameId: flat[i], trendingScore: Number(flat[i+1]) });
    }
    return result;
  }

  //----------------------------------------ACTIVE PLAYERS------------------------------------------
  async markPlayerActive(gameId, frameId){
    const key =`active:players:${gameId}`;
    return this.redis.sadd(key, frameId);
  }

  async markPlayerInactive(gameId, frameId){
    const key= `active:players:${gameId}`;
    return this.redis.srem(key,frameId);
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
    return this.redis.scard(`active:players:${gameId}`);
  }

  async getActivePlayersSingleplayer(gameId){
    return this.redis.zcount(`active:heartbeat:${gameId}`, Date.now(), "+inf");
  }

  async getActivePlayersAsync(gameId){
    return 0;
  }

  async getActivePlayersBatchMultiplayer(gameIds){
    const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>pipeline.scard(`active:players:${id}`));
    const results=await pipeline.exec();
    return new Map(gameIds.map((id,i)=>[id,results[i][1]]));
  }

  async getActivePlayersBatchSingleplayer(gameIds){
    const now=Date.now();
    const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>pipeline.zcount(`active:heartbeat:${id}`, now, "+inf"));
    const results=await pipeline.exec();
    return new Map(gameIds.map((id,i)=>[id,results[i][1]]));
  }

  //----------------------------------------UNIQUE PLAYERS------------------------------------------
  async recordUniquePlayer(gameId, regionCode, userId, multi = null){
    await this._run(multi, (p)=>{
      p.pfadd(`uniq:${gameId}`, userId);
      if(regionCode) p.pfadd(`uniq:${gameId}:region:${regionCode}`, userId);
    });
  }

  async getUniquePlayers(gameId, regionCode=null){
    const key = regionCode? `uniq:${gameId}:region:${regionCode}` : `uniq:${gameId}`;
    return this.redis.pfcount(key);
  }

  async getUniquePlayersBatch(gameIds, regionCode=null){
    const pipeline = this.redis.pipeline();
    gameIds.forEach(id=>pipeline.pfcount(regionCode? `uniq:${id}:region:${regionCode}` : `uniq:${id}`));
    const result = await pipeline.exec();
    return new Map(gameIds.map((id, i)=> [id, result[i][1]]));
  }
}

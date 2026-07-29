const HARD_FALLBACK_TTL = 86400;
export class RedisSessionRepo {
  constructor(redisclient) {
    this.redis = redisclient;
  }
  async saveSession(token, sessionData, ttl) {
    if (!token || !sessionData) {
      throw new Error(
        "[RedisSessionRP]: Save sesion cannont have empty token or sessiondata",
      );
    }
    const key = `Gamesession:${token.trim()}`;
    if (!sessionData.createdAt) {
      sessionData.createdAt = Date.now();
    }
    let result = "";
    if (ttl) {
      result = await this.redis.set(
        key,
        JSON.stringify(sessionData),
        "EX",
        ttl,
      );
    } else {
      result = await this.redis.set(
        key,
        JSON.stringify(sessionData),
        "EX",
        HARD_FALLBACK_TTL,
      );
    }

    if (result != "OK" || !result) {
      throw Error("[RedisSessionRP]: Some Error occured in Saving Data");
    }
  }

  async markDisconnected(token, ttl = 300) {
    if (!token) {
      throw new Error(
        "[RedisSessionRP]:token not provided in markDisconnected",
      );
    }
    const key = `Gamesession:${token.trim()}`;
    const session = await this.redis.get(key);
    if (!session) {
      console.log("The Session is gone");
      return;
    }
    if (!session.disconnectedAt) {
      session.disconnectedAt = Date.now();
    }
    await this.redis.saveSession(key, session, ttl);
  }
}

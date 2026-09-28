const HARD_FALLBACK_TTL = 86400; // 24 hours

export class RedisRecconectToken {
  constructor(redisClient) {
    this.redis = redisClient;
  }

  async saveSession(token, sessionData, ttl) {
    if (!token || !sessionData) {
      throw new Error(
        "[RedisSessionRP]: Save session cannot have empty token or sessionData",
      );
    }

    const key = `Gamesession:${token.trim()}`;

    const dataToSave = {
      ...sessionData,
      createdAt: sessionData.createdAt || Date.now(),
    };

    const finalTtl = ttl || HARD_FALLBACK_TTL;
    const result = await this.redis.set(
      key,
      JSON.stringify(dataToSave),
      "EX",
      finalTtl,
    );

    if (result !== "OK") {
      throw new Error("[RedisSessionRP]: Some Error occurred in Saving Data");
    }
  }

  async markDisconnected(token, ttl = 300) {
    if (!token) {
      throw new Error(
        "[RedisSessionRP]: token not provided in markDisconnected",
      );
    }

    const key = `Gamesession:${token.trim()}`;
    const rawSession = await this.redis.get(key);

    if (!rawSession) {
      console.log("[RedisSessionRepo]: The Session is already gone");
      return;
    }

    const session = JSON.parse(rawSession);

    if (!session.disconnectedAt) {
      session.disconnectedAt = Date.now();
    }
    await this.saveSession(token, session, ttl);
  }

  async consumeToken(token) {
    try {
      if (!token) {
        throw new Error(
          "[RedisSessionRepo]: token caanot be empty ffor the consumeSession",
        );
      }
      const key = `Gamesession:${token.trim()}`;
      const result = await this.redis.getdel(key);
      if (!result) {
        throw new Error(
          "[RedisSessionRepo]: either the token is expired or invalid",
        );
      }
      const session = JSON.parse(result);
      return session;
    } catch (error) {
      throw new Error(`"[RedisSessionRepo]: Some error had occured " ${error}`)
    }
  }

  // makes a token unusable (player left the match, or a newer token was issued)
  async revokeToken(token) {
    if (!token) return;
    await this.redis.del(`Gamesession:${token.trim()}`);
  }
}

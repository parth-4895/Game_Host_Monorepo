export class RedisWsTokenVerifierRepo {
  constructor(reddisclient) {
    this.redis = reddisclient;
  }
  async saveToken(userId, roomId, token, ttl = 20) {
    try {
      if (!userId || !roomId || !token) {
        throw new Error(
          "[RedisWsTokenVerifierRepo ]: userId roomId and token cannot be empty",
        );
      }
      const key = `wsAuthToken:${token}`;
      const packet = { userId, roomId };
      const result = await this.redis.set(
        key,
        JSON.stringify(packet),
        "EX",
        ttl,
      );
      if (result != "OK" || !result) {
        throw Error(
          "[RedisWsTokenVerifierRepo]: token has not been save to the db",
        );
      }
    } catch (error) {
      throw new Error(
        `"[RedisWsTokenVerifierRepo ]: some error occured"${error}`,
      );
    }
  }

  async consumeToken(token) {
    if (!token) {
      throw new Error("[RedisWsTokenVerifierRepo ]:token cannot be empty");
    }
    const key = `wsAuthToken:${token}`;
    const result = await this.redis.getdel(key);
    if (!result) {
      throw new Error(
        "[RedisWsTokenVerifierRepo]:either the token is expired or not valid",
      );
    }
    const output = JSON.parse(output);
    if (!output.userId || !output.roomId) {
      throw new Error(
        "[RedisWsTokenVerifierRepo]: the output data from the db is invlaid ",
      );
    }
    return output;
  }
}

export class ReddisWsTokenVerifierRepo {
  constructor(reddisclient) {
    this.redis = reddisclient;
  }
  async saveToken(userId, roomId, token, ttl = 20) {
    try {
      if (!userId || !roomId || !token) {
        throw new Error(
          "[ReddisWsTokenVerifierRepo ]: userId roomId and token cannot be empty",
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
          "[ReddisWsTokenVerifierRepo]: token has not been save to the db",
        );
      }
    } catch (error) {
      throw new Error(
        `"[ReddisWsTokenVerifierRepo ]: some error occured"${error}`,
      );
    }
  }

  async consumeToken(token) {
    if (!token) {
      throw new Error("[ReddisWsTokenVerifierRepo ]:token cannot be empty");
    }
    const key = `wsAuthToken:${token}`;
    const result = await this.redis.getdel(key);
    if (!result) {
      throw new Error(
        "[ReddisWsTokenVerifierRepo]:either the token is expired or not valid",
      );
    }
    const output = JSON.parse(result);
    if (!output.userId || !output.roomId) {
      throw new Error(
        "[ReddisWsTokenVerifierRepo]: the output data from the db is invlaid ",
      );
    }
    return output;
  }
}

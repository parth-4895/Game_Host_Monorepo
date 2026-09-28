import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const HARD_FALLBACK_TTL = 86400; // 24 hours
const log = getLogger("redis");

export class RedisRecconectToken {
  constructor(redisClient) {
    this.redis = redisClient;
  }

  async saveSession(token, sessionData, ttl) {
    if (!token || !sessionData) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRecconectToken.saveSession" });
    }

    const key = `Gamesession:${token.trim()}`;
    const dataToSave = {
      ...sessionData,
      createdAt: sessionData.createdAt || Date.now(),
    };

    const result = await this.redis.set(key, JSON.stringify(dataToSave), "EX", ttl || HARD_FALLBACK_TTL);
    if (result !== "OK") {
      throw new AppError(Errors.REDIS_WRITE_FAILED, { key: "Gamesession:*", result });
    }
  }

  async markDisconnected(token, ttl = 300) {
    if (!token) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRecconectToken.markDisconnected" });
    }

    const key = `Gamesession:${token.trim()}`;
    const rawSession = await this.redis.get(key);

    if (!rawSession) {
      log.debug("markDisconnected: the session is already gone");
      return;
    }

    const session = JSON.parse(rawSession);
    if (!session.disconnectedAt) {
      session.disconnectedAt = Date.now();
    }
    await this.saveSession(token, session, ttl);
  }

  // single use: the token is deleted as it is read
  async consumeToken(token) {
    if (!token) {
      throw new AppError(Errors.WS_TOKEN_MISSING);
    }
    const result = await this.redis.getdel(`Gamesession:${token.trim()}`);
    if (!result) {
      throw new AppError(Errors.WS_RESUME_TOKEN_INVALID);
    }
    const session = JSON.parse(result);
    if (!session.userId || !session.roomId) {
      throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { kind: "reassumption token" });
    }
    return session;
  }

  // makes a token unusable (player left the match, or a newer token was issued)
  async revokeToken(token) {
    if (!token) return;
    await this.redis.del(`Gamesession:${token.trim()}`);
  }
}

import { AppError, Errors } from "@game-portal/errors";
import { TtlMap } from "./ttlMap.js";

const HARD_FALLBACK_TTL = 86_400;

export class MemoryReconnectTokens {
  constructor({ entries = new TtlMap(), now = () => Date.now() } = {}) {
    this.entries = entries;
    this.now = now;
  }

  async saveSession(token, sessionData, ttl) {
    if (!token || !sessionData) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRecconectToken.saveSession" });
    }
    this.entries.set(this.#key(token), {
      ...sessionData,
      createdAt: sessionData.createdAt || this.now(),
    }, ttl || HARD_FALLBACK_TTL);
  }

  async markDisconnected(token, ttl = 300) {
    if (!token) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRecconectToken.markDisconnected" });
    }
    const session = this.entries.get(this.#key(token));
    if (!session) return;
    if (!session.disconnectedAt) session.disconnectedAt = this.now();
    await this.saveSession(token, session, ttl);
  }

  async consumeToken(token) {
    if (!token) {
      throw new AppError(Errors.WS_TOKEN_MISSING);
    }
    const session = this.entries.take(this.#key(token));
    if (!session) {
      throw new AppError(Errors.WS_RESUME_TOKEN_INVALID);
    }
    if (!session.userId || !session.roomId) {
      throw new AppError(Errors.WS_TOKEN_DATA_INVALID, { kind: "reassumption token" });
    }
    return session;
  }

  async revokeToken(token) {
    if (token) this.entries.delete(this.#key(token));
  }

  #key(token) {
    return `Gamesession:${token.trim()}`;
  }
}

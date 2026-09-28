import { AppError, Errors } from "@game-portal/errors";

const HARD_FALLBACK_TTL = 86400;

export class RedisGameStateRepo {
  constructor(redisclient) {
    this.redis = redisclient;
  }

  async saveGameState(roomCode, gameState, ttl = null) {
    // the gamestate should be a createdAt tagged string input
    if (!roomCode || !gameState) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "saveGameState", roomCode });
    }
    const key = `GameRooms:${roomCode}`;
    const result = await this.redis.set(key, gameState, "EX", ttl || HARD_FALLBACK_TTL);
    if (result !== "OK") {
      throw new AppError(Errors.REDIS_WRITE_FAILED, { key, result });
    }
  }

  async getGameState(roomCode) {
    // rember the returend gamestate is a string
    if (!roomCode) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "getGameState" });
    }
    const gamestate = await this.redis.get(`GameRooms:${roomCode}`);
    return gamestate || null;
  }

  async delGameState(roomCode, gameState, ttl = 300) {
    if (!roomCode || !gameState) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "delGameState", roomCode });
    }
    const key = `GameRooms:${roomCode}`;
    const result = await this.redis.set(key, gameState, "EX", ttl);
    if (result !== "OK") {
      throw new AppError(Errors.REDIS_WRITE_FAILED, { key, result });
    }
  }

  // removes the state right away (match over, nothing to restore any more)
  async clearGameState(roomCode) {
    if (!roomCode) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "clearGameState" });
    }
    await this.redis.del(`GameRooms:${roomCode}`);
  }
}

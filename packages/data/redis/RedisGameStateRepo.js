const HARD_FALLBACK_TTL = 86400;
export class RedisGameStateRepo {
  constructor(redisclient) {
    this.redis = redisclient;
  }
  async saveGameState(roomCode, gameState, ttl = null) {
    // the gamestate should be a createdAt tagged string input
    if (!roomCode || !gameState) {
      throw Error(
        "[RedisGameStateRepo]: roomCode and gameState should be defined",
      );
    }
    const key = `GameRooms:${roomCode}`;
    let result = "";
    if (ttl) {
      result = await this.redis.set(key, gameState, "EX", ttl);
    } else {
      result = await this.redis.set(key, gameState, "EX", HARD_FALLBACK_TTL);
    }

    if (result != "OK" || !result) {
      throw Error("[RedisGameStateRepo]: Some Error occured in Saving Data");
    }
  }

  async getGameState(roomCode) {
    // rember the returend gamestate is a string
    if (!roomCode) {
      throw Error("[RedisGameStateRepo]: roomCode is not given");
    }
    const key = `GameRooms:${roomCode}`;
    const gamestate = await this.redis.get(key);
    if (!gamestate) {
      return null;
    }
    return gamestate;
  }

  async delGameState(roomCode, gameState, ttl = 300) {
    if (!roomCode || !gameState) {
      throw Error(
        "[RedisGameStateRepo]: roomCode and gameState should be defined",
      );
    }
    const key = `GameRooms:${roomCode}`;
    const result = await this.redis.set(key, gameState, "EX", ttl);
    if (result != "OK" || !result) {
      throw Error("[RedisGameStateRepo]: Some Error occured in Saving Data");
    }
  }

  // removes the state right away (match over, nothing to restore any more)
  async clearGameState(roomCode) {
    if (!roomCode) {
      throw Error("[RedisGameStateRepo]: roomCode is not given");
    }
    await this.redis.del(`GameRooms:${roomCode}`);
  }
}

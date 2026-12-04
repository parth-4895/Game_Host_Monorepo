import { AppError, Errors } from "@game-portal/errors";
import { TtlMap } from "./ttlMap.js";

const HARD_FALLBACK_TTL = 86_400;

export class MemoryGameStateRepo {
  constructor({ entries = new TtlMap() } = {}) {
    this.entries = entries;
  }

  async saveGameState(roomCode, gameState, ttl = null) {
    if (!roomCode || !gameState) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "saveGameState", roomCode });
    }
    this.entries.set(this.#key(roomCode), gameState, ttl || HARD_FALLBACK_TTL);
  }

  async getGameState(roomCode) {
    if (!roomCode) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "getGameState" });
    }
    return this.entries.get(this.#key(roomCode));
  }

  async delGameState(roomCode, gameState, ttl = 300) {
    if (!roomCode || !gameState) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "delGameState", roomCode });
    }
    this.entries.set(this.#key(roomCode), gameState, ttl);
  }

  async clearGameState(roomCode) {
    if (!roomCode) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "clearGameState" });
    }
    this.entries.delete(this.#key(roomCode));
  }

  #key(roomCode) {
    return `GameRooms:${roomCode}`;
  }
}

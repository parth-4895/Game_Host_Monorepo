import { AppError, Errors } from "@game-portal/errors";

export class RedisRoomManager {
  constructor(redisClient) {
    this.redis = redisClient;
  }

  async addRoom(roomId, roomData, ttl = 86400) {
    if (!roomId || !roomData) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRoomManager.addRoom", roomId });
    }

    const key = `RoomManager:${roomId.trim()}`;
    const result = await this.redis.set(key, JSON.stringify(roomData), "EX", ttl);

    if (result !== "OK") {
      throw new AppError(Errors.REDIS_WRITE_FAILED, { key, result });
    }
  }

  async getRoom(roomId) {
    if (!roomId) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRoomManager.getRoom" });
    }

    const key = `RoomManager:${roomId.trim()}`;
    const room = await this.redis.get(key);

    if (!room) {
      throw new AppError(Errors.ROOM_NOT_FOUND, { roomId, source: "redis" });
    }
    return JSON.parse(room);
  }

  async delRoom(roomId, hostId) {
    if (!roomId || !hostId) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRoomManager.delRoom", roomId, hostId });
    }
    const room = await this.getRoom(roomId);

    if (hostId !== room.host) {
      throw new AppError(Errors.NOT_HOST, { roomId, userId: hostId });
    }
    const key = `RoomManager:${roomId.trim()}`;
    await this.redis.expire(key, 300);
  }
}

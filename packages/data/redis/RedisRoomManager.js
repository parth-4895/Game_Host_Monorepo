export class RedisRoomManager {
  constructor(redisClient) {
    this.redis = redisClient;
  }

  async addRoom(roomId, roomData, ttl = 86400) {
    try {
      if (!roomId || !roomData) {
        throw new Error(
          "[RedisRoomManager]: roomId and roomData are required for adding the room",
        );
      }

      const key = `RoomManager:${roomId.trim()}`;
      const result = await this.redis.set(
        key,
        JSON.stringify(roomData),
        "EX",
        ttl,
      );

      if (result !== "OK") {
        throw new Error(
          "[RedisRoomManager]: Some Error occurred in Saving Data",
        );
      }
    } catch (error) {
      throw new Error(
        `[RedisRoomManager]: unable to add in the room - ${error.message}`,
      );
    }
  }

  async getRoom(roomId) {
    if (!roomId) {
      throw new Error(
        "[RedisRoomManager]: roomId should be there to get the room",
      );
    }

    const key = `RoomManager:${roomId.trim()}`;
    const room = await this.redis.get(key);

    if (!room) {
      throw new Error(
        "[RedisRoomManager]: the room is either not there or deleted",
      );
    }
    return JSON.parse(room);
  }

  async delRoom(roomId, hostId) {
    if (!roomId || !hostId) {
      throw new Error(
        "[RedisRoomManager]: roomId and hostId should be there to del the room",
      );
    }
    const room = await this.getRoom(roomId);

    if (hostId !== room.host) {
      throw new Error("[RedisRoomManager]: only host can delete the room");
    }
    const key = `RoomManager:${roomId.trim()}`;
    await this.redis.expire(key, 300);
  } 
}

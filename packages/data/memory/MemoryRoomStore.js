import { AppError, Errors } from "@game-portal/errors";
import { TtlMap } from "./ttlMap.js";

const ROOM_TTL_SECONDS = 86_400;
const CLOSED_ROOM_TTL_SECONDS = 300;

export class MemoryRoomStore {
  constructor({ entries = new TtlMap() } = {}) {
    this.entries = entries;
  }

  async addRoom(roomId, roomData, ttl = ROOM_TTL_SECONDS) {
    if (!roomId || !roomData) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRoomManager.addRoom", roomId });
    }
    this.entries.set(this.#key(roomId), roomData, ttl);
  }

  async getRoom(roomId) {
    if (!roomId) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRoomManager.getRoom" });
    }
    const room = this.entries.get(this.#key(roomId));
    if (!room) {
      throw new AppError(Errors.ROOM_NOT_FOUND, { roomId, source: "memory" });
    }
    return room;
  }

  async delRoom(roomId, hostId) {
    if (!roomId || !hostId) {
      throw new AppError(Errors.REDIS_ARGS_MISSING, { method: "RedisRoomManager.delRoom", roomId, hostId });
    }
    const room = await this.getRoom(roomId);
    if (hostId !== room.host) {
      throw new AppError(Errors.NOT_HOST, { roomId, userId: hostId });
    }
    this.entries.set(this.#key(roomId), room, CLOSED_ROOM_TTL_SECONDS);
  }

  #key(roomId) {
    return `RoomManager:${roomId.trim()}`;
  }
}

import { Room } from "./RoomState.js";
import { AppError, Errors } from "@game-portal/errors";

export class RoomdbHandler {
  constructor() {
    this.activeRooms = new Map();
  }

  #codegen() {
    const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let code = "";
    for (let i = 0; i < 6; i++) {
      const index = Math.floor(Math.random() * characters.length);
      code += characters[index];
    }
    return code;
  }

  // Keeping this async is smart for your future Redis integration
  async GameCodeGen() {
    const iterationEL = 100;
    let i = 0;
    while (i <= iterationEL) {
      const code = this.#codegen();
      const room = this.activeRooms.get(code);
      if (!room) {
        return code;
      }
      i++;
    }
    throw new AppError(Errors.ROOM_CODE_EXHAUSTED, { tries: iterationEL + 1, activeRooms: this.activeRooms.size });
  }

  async addRoom(
    gameId,
    assignedWorkerId,
    maxPlayer,
    minPlayer,
    isPrivate,
    host,
  ) {
    if (
      gameId === undefined ||
      assignedWorkerId === undefined ||
      maxPlayer === undefined ||
      minPlayer === undefined ||
      isPrivate === undefined ||
      host === undefined
    ) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, {
        method: "RoomdbHandler.addRoom", gameId, assignedWorkerId, maxPlayer, minPlayer, isPrivate, host,
      });
    }
    const roomId = await this.GameCodeGen();

    const room = new Room(
      roomId,
      gameId,
      assignedWorkerId,
      maxPlayer,
      minPlayer,
      isPrivate,
      host,
    );

    this.activeRooms.set(roomId, room);
    return roomId;
  }

  async updateRoom(roomId, room) {
    if (!roomId || !room) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "RoomdbHandler.updateRoom", roomId });
    }
    if (!this.activeRooms.has(roomId)) {
      throw new AppError(Errors.ROOM_NOT_FOUND, { roomId });
    }
    this.activeRooms.set(roomId, room);
  }

  async getRoom(roomId) {
    if (!roomId) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "RoomdbHandler.getRoom" });
    }
    const room = await this.activeRooms.get(roomId);

    if (!room) {
      throw new AppError(Errors.ROOM_NOT_FOUND, { roomId });
    }
    return room;
  }
  async delRoom(roomId, hostId) {
    if (!roomId || !hostId) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "RoomdbHandler.delRoom", roomId, hostId });
    }
    const room = await this.getRoom(roomId);
    if (hostId !== room.host) {
      throw new AppError(Errors.NOT_HOST, { roomId, userId: hostId, action: "delete room" });
    }
    this.activeRooms.delete(roomId);
  }
}

import { Room } from "./RoomState.js";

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
    throw new Error("[RoomdbHandler]: unable to generate the unique code");
  }

  async addRoom(
    gameId,
    assignedWorkerId,
    maxPlayer,
    minPlayer,
    isPrivate,
    host,
  ) {
    try {
      if (
        gameId === undefined ||
        assignedWorkerId === undefined ||
        maxPlayer === undefined ||
        minPlayer === undefined ||
        isPrivate === undefined ||
        host === undefined
      ) {
        throw new Error(
          "[RoomdbHandler]: missing credentials for creating the room",
        );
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
    } catch (err) {
      throw new Error(
        `[RoomdbHandler]: unable to create room - ${err.message}`,
      );
    }
  }

  async updateRoom(roomId, room) {
    if (!roomId || !room) {
      throw new Error(
        "[RoomdbHandler]: roomId and room is required for getting the game",
      );
    }
    if (!this.activeRooms.has(roomId)) {
      throw Error("[RoomdbHandler]: this room does not exists");
    }
    this.activeRooms.set(roomId, room);
  }

  async getRoom(roomId) {
    if (!roomId) {
      throw new Error(
        "[RoomdbHandler]: roomId is required for getting the room",
      );
    }
    const room = await this.activeRooms.get(roomId);

    if (!room) {
      throw new Error("[RoomdbHandler]: Room not found");
    }
    return room;
  }
  async delRoom(roomId, hostId) {
    if (!roomId || !hostId) {
      throw new Error(
        "[RoomdbHandler]: roomId and hostId are required for deleting the room",
      );
    }
    const room = await this.getRoom(roomId);
    if (hostId !== room.host) {
      throw new Error("[RoomdbHandler]: only host can delete the room");
    }
    this.activeRooms.delete(roomId);
  }
}

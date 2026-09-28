// the only file that talks to the room db's, the in-memory RoomdbHandler is the source
// for the game server and every change is written through to redis so the api server can read it
export class RoomManager {
  constructor(
    gameEngineRegistry,
    networkDispatcher,
    reconnectionManager,
    catalogUtils,
    HandleWorker,
    RoomdbHandler,
    redisRoomManager,
    location = {},
  ) {
    // which machine holds the rooms and where clients connect, saved on every room
    // so the api can send room commands to the right machine and hand out the right ws url
    this.machineId = location.machineId ?? "local";
    this.wsUrl = location.wsUrl ?? null;
    this.RoomdbHandler = RoomdbHandler;
    this.redisRoomManager = redisRoomManager;
    this.gameEngineRegistry = gameEngineRegistry;
    this.networkDispatcher = networkDispatcher;
    this.reconnectionManager = reconnectionManager;
    this.catalogUtils = catalogUtils;
    this.HandleWorker = HandleWorker; // for assigning the worker in V1
  }

  async #saveRoom(room) {
    await this.RoomdbHandler.updateRoom(room.roomId, room);
    await this.redisRoomManager.addRoom(room.roomId, room);
  }

  async listRooms() {
    return [...this.RoomdbHandler.activeRooms.values()];
  }

  async getRoomData(roomId) {
    return this.RoomdbHandler.getRoom(roomId);
  }

  async createRoom(gameId, hostId, setting = {}) {
    try {
      if (!gameId || !hostId) {
        throw new Error("[RoomManager]: gameId and hostId are required");
      }

      const game = await this.catalogUtils.getGame(gameId);

      const assignedWorkerId = this.HandleWorker
        ? this.HandleWorker.assignWorker(gameId)
        : "worker-0";

      const maxPlayer = setting.maxPlayer ?? game.maxPlayers;
      const minPlayer = setting.minPlayer ?? game.minPlayers;
      if (
        minPlayer < game.minPlayers ||
        maxPlayer > game.maxPlayers ||
        minPlayer > maxPlayer
      ) {
        throw new Error(
          `players must stay within ${game.minPlayers}-${game.maxPlayers} for this game`,
        );
      }
      const isPrivate = true;

      const roomId = await this.RoomdbHandler.addRoom(
        gameId,
        assignedWorkerId,
        maxPlayer,
        minPlayer,
        isPrivate,
        hostId,
      );
      const room = await this.RoomdbHandler.getRoom(roomId);
      room.gameVersion = game.latestVersion;
      room.machineId = this.machineId;
      room.wsUrl = this.wsUrl;
      await this.#saveRoom(room);

      // TODO: add the message dispatcher for the creation room

      return roomId;
    } catch (error) {
      throw new Error(
        `[RoomManager]: unable to create room - ${error.message}`,
      );
    }
  }

  async joinRoom(roomId, userId) {
    if (!roomId || !userId) {
      throw new Error("[RoomManager]: roomId and userId are needed to join");
    }

    const room = await this.RoomdbHandler.getRoom(roomId);
    const isHost = userId === room.host;

    room.addPlayer(userId, isHost);

    await this.#saveRoom(room);

    // TODO: add the message dispatcher for the player joined
    return room;
  }

  async removePlayer(roomId, hostId, targetId) {
    if (!roomId || !hostId || !targetId) {
      throw new Error(
        "[RoomManager]: roomId, hostId and targetId should be there for removing the player",
      );
    }

    const room = await this.RoomdbHandler.getRoom(roomId);
    room.removePlayer(hostId, targetId);

    await this.#saveRoom(room);

    // TODO: add the message dispatcher for the player removed
  }

  async startMatch(roomId, userId) {
    const room = await this.RoomdbHandler.getRoom(roomId);
    room.startMatch(userId);
    await this.#saveRoom(room);
    return room;
  }

  // used when the worker could not start the game
  async revertMatchStart(roomId) {
    const room = await this.RoomdbHandler.getRoom(roomId);
    room.revertMatchStart();
    await this.#saveRoom(room);
  }

  async endMatch(roomId) {
    const room = await this.RoomdbHandler.getRoom(roomId);
    room.endMatch();
    await this.#saveRoom(room);
    return room;
  }

  async leaveRoom(roomId, userId) {
    const room = await this.RoomdbHandler.getRoom(roomId);
    room.players = room.players.filter((p) => p.playerId !== userId);
    await this.#saveRoom(room);
    return room;
  }

  async deleteRoom(roomId, hostId) {
    // redis keeps the key a few minutes after delRoom, so mark it CLOSED first
    // otherwise the api would still see an open room
    const room = await this.RoomdbHandler.getRoom(roomId);
    room.phase = "CLOSED";
    await this.redisRoomManager.addRoom(roomId, room);
    await this.RoomdbHandler.delRoom(roomId, hostId);
    await this.redisRoomManager.delRoom(roomId, hostId);
  }

  async handleDisconnect(userId, roomId) {
    if (!userId || !roomId) {
      throw new Error(
        "[RoomManager]: valid userid and roomid is needed for handleDisconnect",
      );
    }

    const room = await this.RoomdbHandler.getRoom(roomId);

    // a running match never loses players, its disconnects are handled by the ReconnectionManager
    if (room.phase === "waiting") {
      room.players = room.players.filter((p) => p.playerId !== userId);
      await this.#saveRoom(room);
    }
  }

  // status: "connected" | "soft_ghost" | "hard_ghost" | "left"
  async setPlayerStatus(roomId, userId, status) {
    const room = await this.RoomdbHandler.getRoom(roomId);
    const marks = {
      connected: () => room.markReconnected(userId),
      soft_ghost: () => room.markAsSoftGhost(userId),
      hard_ghost: () => room.markAsHardGhost(userId),
      left: () => room.markAsLeft(userId),
    };
    if (!marks[status]) {
      throw new Error(`[RoomManager]: unknown player status ${status}`);
    }
    marks[status]();
    await this.#saveRoom(room);
    return room;
  }
}

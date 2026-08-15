export class RoomManager {
  constructor(
    gameEngineRegistry,
    networkDispatcher,
    reconnectionManager,
    catalogUtils,
    HandleWorker,
    RoomdbHandler,
  ) {
    this.RoomdbHandler = RoomdbHandler;
    this.gameEngineRegistry = gameEngineRegistry;
    this.networkDispatcher = networkDispatcher;
    this.reconnectionManager = reconnectionManager;
    this.catalogUtils = catalogUtils;
    this.HandleWorker = HandleWorker; // for assigning the worker in V1
  }

  async getROOM(roomId) {
    return this.RoomdbHandler.getROOM(roomId);
  }

  async createRoom(gameId, hostId, setting = {}) {
    try {
      if (!gameId || !hostId) {
        throw new Error("[RoomManager]: gameId and hostId are required");
      }

      const game = await this.catalogUtils.getGame(gameId);

      const assignedWorkerId = this.HandleWorker
        ? this.HandleWorker.assignWorker(gameId)
        : "worker-1";

      const maxPlayer = setting.maxPlayer ?? game.playerConfig.maxPlayer;
      const minPlayer = setting.minPlayer ?? game.playerConfig.minPlayer;
      const isPrivate = true;

      const roomId = await this.RoomdbHandler.addRoom(
        gameId,
        assignedWorkerId,
        maxPlayer,
        minPlayer,
        isPrivate,
        hostId,
      );

      // TODO: add the message dispatcher for the creation room

      return roomId;
    } catch (error) {
      throw new Error(
        `[RoomManager]: unable to create room - ${error.message}`,
      );
    }
  }

  async joinRoom(ws) {
    if (!ws || !ws.roomId || !ws.userId) {
      throw new Error(
        "[RoomManager]: valid ws with roomId and userId is needed",
      );
    }

    const { roomId, userId } = ws;

    // FIX: Await the DB fetch
    const room = await this.RoomdbHandler.getRoom(roomId);
    const isHost = userId === room.host;

    room.addPlayer(userId, isHost);

    await this.RoomdbHandler.updateRoom(roomId, room);

    // TODO: add the message dispatcher for the player joined
  }

  async removePlayer(roomId, hostId, targetId) {
    if (!roomId || !hostId || !targetId) {
      throw new Error(
        "[RoomManager]: roomId, hostId and targetId should be there for removing the player",
      );
    }

    const room = await this.RoomdbHandler.getRoom(roomId);
    room.removePlayer(hostId, targetId);

    await this.RoomdbHandler.updateRoom(roomId, room);

    // TODO: add the message dispatcher for the player removed
  }

  async handleDisconnect(userId, roomId) {
    if (!userId || !roomId) {
      throw new Error(
        "[RoomManager]: valid userid and roomid is needed for handleDisconnect",
      );
    }

    const room = await this.RoomdbHandler.getRoom(roomId);

    if (room.phase === "waiting") {
      room.players = room.players.filter((p) => p.playerId !== userId);
    } else if (room.phase === "PLAYING") {
      room.markAsSoftGhost(userId);
      await this.reconnectionManager.handleSoftGhost(roomId, userId);
    }

    await this.RoomdbHandler.updateRoom(roomId, room);
  }
  async handleReconnect(userId, roomId) {
    if (!userId || !roomId) {
      throw new Error(
        "[RoomManager]: userId and roomId are needed for reconnecting",
      );
    }

    const room = await this.RoomdbHandler.getRoom(roomId);

    room.markReconnected(userId);

    await this.RoomdbHandler.updateRoom(roomId, room);

    // TODO: Dispatch message to inform peers the player is back online
  }
}

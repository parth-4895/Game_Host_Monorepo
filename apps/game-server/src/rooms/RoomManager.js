import { Room } from "./RoomState";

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
    this.HandleWorker = HandleWorker; // for assigning the worker in the version 1 only dummy
  }

  async createRoom(gameId, hostId, setting = {}) {
    // this is the function that only handle the privarte room for the v1
    try {
      if ((!gameId, !hostId)) {
        throw new Error("gameId", "hostId");
      }
      const game = this.catalogUtils.getGame(gameId);
      const assignedWorkerId = this.HandleWorker.assignWorker(roomId);
      const maxPlayer = setting.maxPlayer ?? game.playerConfig.maxPlayer;
      const minPlayer = setting.minPlayer ?? game.playerConfig.minPlayer;
      const isPrivate = true;
      const host = hostId;

      const room = this.RoomdbHandler.addRoom(
        gameId,
        assignedWorkerId,
        maxPlayer,
        minPlayer,
        isPrivate,
        host,
      );
    } catch (error) {
      throw new Error(`[RoomManager]:some error occure in creating room`);
    }
  }

  async joinRoom(ws){ //join room will be called after the web socket is opened
    if(!ws){
      throw new Error("[RoomManager] ws is need ed " )
    }

  }
}

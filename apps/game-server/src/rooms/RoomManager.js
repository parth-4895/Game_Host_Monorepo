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

  #codegen() {
    const characters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    let code = "";
    for (let i = 0; i < 6; i++) {
      const index = Math.floor(Math.random() * characters.length);
      code += characters[index];
    }
    return code;
  }

  async GameCodeGen() {
    const iterationEL = 100;
    let i = 0;
    while (i <= iterationEL) {
      const code = this.#codegen();
      const room = this.activeRooms.get(code); // in future when the game server is divided we need to switch this to reddis
      if (!room) {
        return code;
      }
      i++;
    }
    throw new Error("[RoomManager]: unable to generate the unique code");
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
    } catch (error) {}
  }
}

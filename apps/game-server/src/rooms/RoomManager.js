import { Room } from "./RoomState";

export class RoomManager {
  constructor(gameEngineRegistry, networkDispatcher, reconnectionManager) {
    this.activeRooms = new Map();
    this.gameEngineRegistry = gameEngineRegistry;
    this.networkDispatcher = networkDispatcher;
    this.reconnectionManager = reconnectionManager;
  }
  createRoom(gameId,hostId,setting={}){
    
  }
}

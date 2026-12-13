import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("rooms");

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

  async createRoom(gameId, hostId, setting = {}, expectedReleaseId) {
    if (!gameId || !hostId) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "createRoom", gameId, hostId });
    }

    const game = await this.catalogUtils.getGame(gameId);
    if (["async","singleplayer"].includes(game.executionModel)) {
      throw new AppError(Errors.GAME_NOT_REALTIME, { gameId });
    }
    if (expectedReleaseId && game.releaseId !== expectedReleaseId) throw new AppError(Errors.RELEASE_CHANGED,{gameId});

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
      throw new AppError(Errors.PLAYER_LIMITS_INVALID, {
        gameId, minPlayer, maxPlayer, allowed: `${game.minPlayers}-${game.maxPlayers}`,
      });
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
    if (game.releaseId) {
      room.releaseReferenceId=`${this.machineId}:${roomId}`;
      await this.catalogUtils.pinRelease(game.releaseId,'room',room.releaseReferenceId);
      room.releaseId=game.releaseId;
      room.release=game.release;
    }
    room.machineId = this.machineId;
    room.wsUrl = this.wsUrl;
    await this.#saveRoom(room);

    log.info({ roomId, gameId, hostId, version: room.gameVersion }, "room created");
    return roomId;
  }

  async joinRoom(roomId, userId) {
    if (!roomId || !userId) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "joinRoom", roomId, userId });
    }

    const room = await this.RoomdbHandler.getRoom(roomId);
    const isHost = userId === room.host;

    room.addPlayer(userId, isHost);

    await this.#saveRoom(room);
    log.debug({ roomId, userId, phase: room.phase, players: room.players.length }, "player joined");

    // TODO: add the message dispatcher for the player joined
    return room;
  }

  async removePlayer(roomId, hostId, targetId) {
    if (!roomId || !hostId || !targetId) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "removePlayer", roomId, hostId, targetId });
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
    if(room.releaseId) await this.catalogUtils.releaseReference?.('room',room.releaseReferenceId??`${this.machineId}:${roomId}`);
  }

  async handleDisconnect(userId, roomId) {
    if (!userId || !roomId) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "handleDisconnect", roomId, userId });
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
      throw new AppError(Errors.UNKNOWN_PLAYER_STATUS, { roomId, userId, status });
    }
    marks[status]();
    await this.#saveRoom(room);
    log.debug({ roomId, userId, status }, "player status");
    return room;
  }
}

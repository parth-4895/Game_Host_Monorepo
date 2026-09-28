import { AppError, Errors } from "@game-portal/errors";

export class Room {
  constructor(
    roomId,
    gameId,
    assignedWorkerId,
    maxPlayer,
    minPlayer,
    isPrivate,
    host,
  ) {
    if (!roomId || !gameId || !assignedWorkerId || !maxPlayer || !minPlayer) {
      throw new AppError(Errors.ROOM_ARGS_MISSING, { method: "new Room", roomId, gameId, assignedWorkerId, maxPlayer, minPlayer });
    }

    if (isPrivate && !host) {
      throw new AppError(Errors.PRIVATE_ROOM_WITHOUT_HOST, { roomId });
    }

    this.roomId = roomId;
    this.phase = "waiting"; // "waiting" | "PLAYING" | "ENDED" | "CLOSED" (deleted)
    this.gameId = gameId;
    this.gameVersion = null; // pinned at creation, the worker loads this version
    this.assignedWorkerId = assignedWorkerId;
    this.maxPlayer = maxPlayer;
    this.minPlayer = minPlayer;
    this.players = [];
    this.isPrivate = isPrivate;
    this.host = host;
    this.createdAt = Date.now();
    this.gameStartedAt = null;
  }

  // players are frozen from here on, only their connectionStatus changes
  startMatch(userId) {
    if (userId !== this.host) {
      throw new AppError(Errors.NOT_HOST, { roomId: this.roomId, userId, action: "START_MATCH" });
    }
    if (this.phase !== "waiting") {
      throw new AppError(Errors.WRONG_PHASE, { roomId: this.roomId, phase: this.phase, action: "START_MATCH" });
    }
    if (this.players.length < this.minPlayer) {
      throw new AppError(Errors.NOT_ENOUGH_PLAYERS, { roomId: this.roomId, players: this.players.length, minPlayer: this.minPlayer });
    }
    this.phase = "PLAYING";
    this.gameStartedAt = Date.now();
  }

  revertMatchStart() {
    this.phase = "waiting";
    this.gameStartedAt = null;
  }

  endMatch() {
    this.phase = "ENDED";
  }

  addPlayer(userId, isHost) {
    const player = {
      playerId: userId,
      isHost: isHost,
      joinedAt: Date.now(),
      connectionStatus: "connected",
    };

    const existing = this.getPlayer(userId);

    if (!existing) {
      if (this.phase !== "waiting") {
        throw new AppError(Errors.ROOM_NOT_JOINABLE, { roomId: this.roomId, userId, phase: this.phase });
      }
      if (this.players.length >= this.maxPlayer) {
        throw new AppError(Errors.ROOM_FULL, { roomId: this.roomId, userId, maxPlayer: this.maxPlayer });
      }
      this.players.push(player);
    } else {
      // a player who left keeps the seat but can never come back to the match
      if (existing.connectionStatus === "left") {
        throw new AppError(Errors.PLAYER_LEFT_MATCH, { roomId: this.roomId, userId });
      }
      if (this.phase === "PLAYING") {
        existing.connectionStatus = "connected";
      }
    }
  }

  removePlayer(hostId, targetId) {
    if (this.host === hostId && this.phase === "waiting") {
      this.players = this.players.filter((p) => p.playerId !== targetId);
    }
  }

  markAsSoftGhost(playerId) {
    const existing = this.getPlayer(playerId);
    if (!existing) return;
    existing.connectionStatus = "soft_ghost";
  }

  markAsHardGhost(playerId) {
    const existing = this.getPlayer(playerId);
    if (!existing) return;
    existing.connectionStatus = "hard_ghost";
  }

  markAsLeft(playerId) {
    const existing = this.getPlayer(playerId);
    if (!existing) return;
    existing.connectionStatus = "left";
  }

  markReconnected(playerId) {
    const existing = this.getPlayer(playerId);
    if (!existing) return;
    existing.connectionStatus = "connected";
  }

  getPlayer(playerId) {
    return this.players.find((p) => p.playerId === playerId);
  }
}

//getRoomData fucntion used in inviteService.createRoomInvite function.
//If name change required, change it there as well

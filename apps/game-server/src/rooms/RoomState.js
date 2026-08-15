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
      throw new Error(
        "[ROOM]: Room cannot be created without the necessary details",
      );
    }

    if (isPrivate && !host) {
      throw new Error("[ROOM]: Private room cannot be made without a host");
    }

    this.roomId = roomId;
    this.phase = "waiting"; // "waiting" | "PLAYING"
    this.gameId = gameId;
    this.assignedWorkerId = assignedWorkerId;
    this.maxPlayer = maxPlayer;
    this.minPlayer = minPlayer;
    this.players = [];
    this.isPrivate = isPrivate;
    this.host = host;
    this.createdAt = Date.now();
    this.gameStartedAt = null;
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
      if (this.players.length < this.maxPlayer && this.phase === "waiting") {
        this.players.push(player);
      } else {
        throw new Error("Either the room is full or not in the waiting phase");
      }
    } else {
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

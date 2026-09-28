import { STREAM_COMMANDS } from "./streamCommands.js";

// the code is sent back to the api, which maps it to an http status
export class CommandError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CommandError";
    this.code = code;
  }
}

// ws close codes for sockets closed by a room command
const CLOSE = {
  LEFT: [4002, "Left the room"],
  KICKED: [4003, "Kicked from the room"],
  ROOM_CLOSED: [4004, "Room closed"],
};

// runs the room commands that come from the api server through the redis stream
export class RoomCommandHandler {
  constructor({ roomManager, dispatcher, connectionManager, reconnectionManager }) {
    this.roomManager = roomManager;
    this.reconnectionManager = reconnectionManager;
    this.dispatcher = dispatcher;
    this.connectionManager = connectionManager;
    this.handlers = {
      CREATE_ROOM: (ctx) => this.#createRoom(ctx),
      LEAVE_ROOM: (ctx) => this.#leaveRoom(ctx),
      KICK_PLAYER: (ctx) => this.#kickPlayer(ctx),
      DELETE_ROOM: (ctx) => this.#closeRoom(ctx.room, "deleted_by_host"),
    };

    for (const command of Object.keys(STREAM_COMMANDS)) {
      if (!this.handlers[command]) {
        throw new Error(`[RoomCommandHandler]: ${command} is enabled in streamCommands.js but has no handler`);
      }
    }
  }

  // -> result data, throws CommandError
  async run({ command, userId, roomId, payload }) {
    const rule = Object.hasOwn(STREAM_COMMANDS, command) ? STREAM_COMMANDS[command] : null;
    if (!rule) {
      throw new CommandError("UNSUPPORTED_COMMAND", `${command} is not a stream command`);
    }
    const parsed = rule.schema.safeParse(payload ?? {});
    if (!parsed.success) {
      throw new CommandError("INVALID_PAYLOAD", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", "));
    }

    let room = null;
    if (rule.scope === "room") {
      room = roomId ? await this.roomManager.getRoomData(roomId).catch(() => null) : null;
      if (!room) {
        throw new CommandError("ROOM_NOT_FOUND", `room ${roomId} does not exist on this machine`);
      }
      if (!rule.phases.includes(room.phase)) {
        throw new CommandError("WRONG_PHASE", `${command} is not allowed while the room is ${room.phase}`);
      }
      if (rule.hostOnly && room.host !== userId) {
        throw new CommandError("NOT_HOST", `only the host can ${command}`);
      }
    }

    return this.handlers[command]({ userId, room, data: parsed.data });
  }

  async #createRoom({ userId, data }) {
    let roomId;
    try {
      roomId = await this.roomManager.createRoom(data.gameId, userId, data.settings ?? {});
    } catch (err) {
      throw new CommandError("CREATE_ROOM_FAILED", err.message);
    }
    const room = await this.roomManager.getRoomData(roomId);
    // the host joins with a ws ticket issued by the api, like everyone else
    return {
      roomId,
      gameId: room.gameId,
      gameVersion: room.gameVersion,
      maxPlayer: room.maxPlayer,
      minPlayer: room.minPlayer,
      machineId: room.machineId,
      wsUrl: room.wsUrl,
    };
  }

  async #leaveRoom({ userId, room }) {
    const player = room.getPlayer(userId);
    if (!player) {
      throw new CommandError("NOT_IN_ROOM", "you are not in this room");
    }
    if (room.phase === "PLAYING") {
      if (player.connectionStatus === "left") {
        throw new CommandError("ALREADY_LEFT", "you already left this match");
      }
      await this.reconnectionManager.markLeft(room.roomId, userId, "voluntary");
      return { roomId: room.roomId, left: true };
    }
    // host leaving a waiting (or ended) room closes it, there is no host transfer yet
    if (userId === room.host) {
      return this.#closeRoom(room, "host_left");
    }
    await this.roomManager.leaveRoom(room.roomId, userId);
    this.connectionManager.closeUserSocket(userId, room.roomId, ...CLOSE.LEFT);
    this.dispatcher.broadcast(this.#playerIds(room), "ROOM_PLAYER_LEFT", {
      roomId: room.roomId,
      userId,
      timestamp: Date.now(),
    });
    return { roomId: room.roomId, left: true };
  }

  async #kickPlayer({ userId, room, data }) {
    const { targetUserId, reason } = data;
    if (targetUserId === userId) {
      throw new CommandError("CANNOT_KICK_SELF", "the host cannot kick themselves");
    }
    if (!room.getPlayer(targetUserId)) {
      throw new CommandError("NOT_IN_ROOM", `${targetUserId} is not in this room`);
    }
    const notify = this.#playerIds(room); // includes the kicked player
    await this.roomManager.removePlayer(room.roomId, userId, targetUserId);
    this.dispatcher.broadcast(notify, "ROOM_PLAYER_KICKED", {
      roomId: room.roomId,
      userId: targetUserId,
      reason: reason ?? null,
      timestamp: Date.now(),
    });
    this.connectionManager.closeUserSocket(targetUserId, room.roomId, ...CLOSE.KICKED);
    return { roomId: room.roomId, kickedUserId: targetUserId };
  }

  async #closeRoom(room, reason) {
    const playerIds = this.#playerIds(room);
    this.dispatcher.broadcast(playerIds, "ROOM_CLOSED", {
      roomId: room.roomId,
      reason,
      timestamp: Date.now(),
    });
    for (const playerId of playerIds) {
      this.connectionManager.closeUserSocket(playerId, room.roomId, ...CLOSE.ROOM_CLOSED);
    }
    await this.roomManager.deleteRoom(room.roomId, room.host);
    return { roomId: room.roomId, closed: true, reason };
  }

  #playerIds(room) {
    return room.players.map((p) => p.playerId);
  }
}

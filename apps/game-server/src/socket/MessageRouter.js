const MESSAGE_MAX_SIZE = 1024; //later to be mapped with the constant file

export class MessageRouter {
  constructor(
    roomManager,
    gameHandler,
    connectionRegistry,
    socketErrorHandler,
    networkDispatcher,
    reconnectionManager,
  ) {
    this.roomManager = roomManager;
    this.gameHandler = gameHandler;
    this.connectionRegistry = connectionRegistry;
    this.socketErrorHandler = socketErrorHandler;
    this.networkDispatcher = networkDispatcher;
    this.reconnectionManager = reconnectionManager;
    this.handlers = new Map();
    this.initialise();
  }

  initialise() {
    // Room lifecycle
    this.handlers.set("HANDSHAKE", (conn, data) =>
      this.handleHandshake(conn, data),
    );

    this.handlers.set("JOIN_ROOM", (conn, data) =>
      this.roomManager.joinRoom(conn.userId, data.roomId),
    );

    this.handlers.set("LEAVE_ROOM", (conn, data) =>
      this.roomManager.leaveRoom(conn.userId, conn.roomId),
    );

    this.handlers.set("KICK_PLAYER", (conn, data) =>
      this.roomManager.kickPlayer(conn.userId, conn.roomId, data.targetUserId),
    );

    this.handlers.set("START_MATCH", (conn, data) =>
      this.roomManager.startGame(conn.roomId, conn.userId),
    );

    // Game actions
    this.handlers.set("GAME_ACTION", (conn, data) =>
      this.gameHandler.processAction(conn.roomId, conn.userId, data),
    );

    this.handlers.set("PLAYER_INPUT", (conn, data) =>
      this.gameHandler.bufferInput(conn.roomId, conn.userId, data),
    );

    // Connection management
    this.handlers.set("CLIENT_SUSPENDED", (conn, data) =>
      this.reconnectionManager.onClientSuspended(conn.userId, conn.roomId),
    );

    this.handlers.set("SUSPEND_PROBE_ACK", (conn, data) =>
      this.reconnectionManager.onProbeAck(conn.userId, data.probeId),
    );

    this.handlers.set("RESUME_SESSION", (conn, data) =>
      this.reconnectionManager.onResumeAttempt(
        conn.socketId,
        data.token,
        data.jwt,
      ),
    );
  }

  handleMessage(connection, rawMessage) {
    try {
      if (rawMessage.length > MESSAGE_MAX_SIZE) {
        return this.socketErrorHandler(
          connection,
          "ILLEGAL_PACKET_SIZE",
          "Packet exceeds maximum allowed size",
        );
      }

      // 2. Parse
      let raw;
      try {
        raw = JSON.parse(rawMessage);
      } catch {
        return this.socketErrorHandler(
          connection,
          "INVALID_JSON",
          "Message is not valid JSON",
        );
      }

      // 3. Validate envelope shape
      const envelopeResult = EnvelopeSchema.safeParse(raw);
      if (!envelopeResult.success) {
        return this.socketErrorHandler(
          connection,
          "INVALID_ENVELOPE",
          "Missing type, seq, or data field",
        );
      }
      const envelope = envelopeResult.data;

      // 4. Auth gate — must HANDSHAKE before anything else
      if (!connection.authenticated && envelope.type !== "HANDSHAKE") {
        return this.socketErrorHandler(
          connection,
          "UNAUTHORIZED",
          "Complete handshake first",
        );
      }

      // 5. Room gate — must be in a room for game/room commands
      const requiresRoom = [
        "GAME_ACTION",
        "PLAYER_INPUT",
        "LEAVE_ROOM",
        "KICK_PLAYER",
        "START_MATCH",
        "CLIENT_SUSPENDED",
      ];
      if (requiresRoom.includes(envelope.type) && !connection.roomId) {
        return this.socketErrorHandler(
          connection,
          "NOT_IN_ROOM",
          "Join a room first",
        );
      }

      //  Validate payload against command-specific schema
      const commandSchema = CommandSchemas[envelope.type];
      if (!commandSchema) {
        return this.socketErrorHandler(
          connection,
          "UNKNOWN_COMMAND",
          `Unknown message type: ${envelope.type}`,
        );
      }

      const payloadResult = commandSchema.safeParse(envelope.data);
      if (!payloadResult.success) {
        return this.socketErrorHandler(
          connection,
          "INVALID_PAYLOAD",
          "Payload does not match schema",
        );
      }

      // 7. Route to handler
      const handler = this.handlers.get(envelope.type);
      if (handler) {
        handler(connection, payloadResult.data);
      }
    } catch (err) {
      // Catch anything unexpected — log it but don't crash
      console.error("[MessageRouter] Unhandled error:", err);
      return this.socketErrorHandler(
        connection,
        "INTERNAL_ERROR",
        "An internal error occurred",
      );
    }
  }

  handleHandshake(connection, payload) {
    const roomContext = this.roomManager.verifyAndJoinRoom(
      connection.userId,
      payload.roomId,
    );
    if (!roomContext) {
      this.socketErrorHandler(
        // this can change depending on the design of the socket error handler
        connection,
        "ROOM_NOT_FOUND",
        "Invalid or expired room code.",
      );
      return;
    }
    connection.roomId = payload.roomId;
    connection.gameId = roomContext.gameId;
    connection.gameType = roomContext.gameType;
    connection.authenticated = true;
    this.networkDispatcher.broadcastToRoom(
      connection.roomId,
      "ROOM_PLAYER_JOINED",
      {
        userId: connection.userId,
        timestamp: Date.now(),
      },
    ); //change depending on the finalized zod schema
  }
}

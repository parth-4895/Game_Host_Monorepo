// ════════════════════════════════════════════════════════════════════════════
//  THE ERROR CATALOG — every error of the game-server, the game workers, the
//  api room commands and the redis repos they use lives in this one file.
//
//  Only the code (eg. "E2001") ever leaves the process (ws messages, api
//  responses, error.message). Look the code up here, or run:
//      pnpm error E2001        (one code)      pnpm error        (all codes)
//
//  throw:   throw new AppError(Errors.ROOM_NOT_FOUND, { roomId })
//  logs:    the code + details always; name, description and stack when the
//           module's log level is debug (packages/config/logging.json)
//
//  ranges:  E1xxx connection & websocket messages
//           E2xxx rooms
//           E3xxx matches & actions
//           E4xxx game workers & the main <-> worker bus
//           E5xxx room commands (api -> redis stream -> game-server)
//           E6xxx games, plugins & the catalog
//           E7xxx redis / data layer
//           E8xxx webrtc transport (apps/game-server/src/transports/webrtc)
//           E9xxx anything unexpected
//
//  adding one: pick the next free code of its range, never reuse or renumber a code
// ════════════════════════════════════════════════════════════════════════════

//   status    - http status when it reaches an api response (500 = our fault)
//   retryable - the client may send the same thing again later
//   message   - what happened, where it comes from and what to check
export const Errors = Object.freeze({
  // ── E1xxx connection & websocket messages ─────────────────────────────────
  WS_INVALID_PATH: {
    code: "E1001", status: 401,
    message: "WebSocket upgrade for a path other than /ws (utils/upgradeHandler.js). Check the url the client connects to.",
  },
  WS_TOKEN_MISSING: {
    code: "E1002", status: 401,
    message: "WebSocket upgrade without ?token=<ticket> or ?resume=<reassumptionToken>. The client must get a ticket from POST /api/rooms or /api/rooms/:roomId/ticket first.",
  },
  WS_TICKET_INVALID: {
    code: "E1003", status: 401,
    message: "The ws ticket (redis wsAuthToken:<token>) is unknown, expired (20s) or already used (single use). Get a new ticket from the api.",
  },
  WS_RESUME_TOKEN_INVALID: {
    code: "E1004", status: 401,
    message: "The reassumption token (redis Gamesession:<token>) is unknown, expired (5h), already used, or revoked because the player left the match or a newer token was issued. Reconnect with a new ticket instead.",
  },
  WS_TOKEN_DATA_INVALID: {
    code: "E1005", status: 401,
    message: "A ticket or reassumption token was found but its stored data has no userId/roomId. Something wrote a malformed value to redis.",
  },
  WS_JOIN_FAILED: {
    code: "E1006", status: 500,
    message: "The socket was accepted but joining the room failed for an unexpected reason (session/connectionManager.js). The log line of the same user/room has the cause.",
  },
  WS_SOCKET_WITHOUT_IDS: {
    code: "E1007", status: 500,
    message: "A socket reached the ConnectionManager without userId/roomId. The upgrade handler must attach both before emitting 'connection'.",
  },
  WS_CLOSED_DURING_HANDSHAKE: {
    code: "E1008", status: 500,
    message: "The client closed the socket while the server was still joining the room / issuing the token. Usually harmless (client went away).",
  },
  WS_MESSAGE_TOO_LARGE: {
    code: "E1009", status: 413,
    message: "A websocket message was larger than 10KB (socket/messageHandlers/HandleMessage.js) and was dropped.",
  },
  WS_INVALID_JSON: {
    code: "E1010", status: 400,
    message: "A websocket message was not valid JSON.",
  },
  WS_UNSUPPORTED_COMMAND: {
    code: "E1011", status: 400,
    message: "The command is not allowed over the websocket (not in socket/messageHandlers/wsCommands.js). Room management goes through the api.",
  },
  WS_INVALID_MESSAGE: {
    code: "E1012", status: 400,
    message: "The message failed the shared zod schema (envelope {type, sequence, timestamp, data} or the command's data, @parthgoyal123/console-sdk-shared CommandSchemas). The log details have the zod issues.",
  },
  WS_COMMAND_NOT_WIRED: {
    code: "E1013", status: 500,
    message: "Startup check: a command is enabled in wsCommands.js but has no handler in HandleMessage.js or no schema in CommandSchemas.",
  },
  CONNECTION_REGISTRY_ARGS: {
    code: "E1014", status: 500,
    message: "ConnectionRegistry was called without a userId (and socket). A bug in the caller.",
  },

  // ── E2xxx rooms ───────────────────────────────────────────────────────────
  ROOM_NOT_FOUND: {
    code: "E2001", status: 404,
    message: "The room does not exist (never created, deleted/CLOSED, or held by another game-server machine). The in-memory room store is rooms/RoomdbHandler.js, the api reads redis RoomManager:<roomId>.",
  },
  ROOM_FULL: {
    code: "E2002", status: 409,
    message: "The room already has maxPlayer players.",
  },
  ROOM_NOT_JOINABLE: {
    code: "E2003", status: 409,
    message: "New players can only join a waiting room; a running match only takes back its own players (who did not leave).",
  },
  PLAYER_LEFT_MATCH: {
    code: "E2004", status: 409,
    message: "The player left this match (voluntarily or the afk window ran out) and can never rejoin it.",
  },
  NOT_HOST: {
    code: "E2005", status: 403,
    message: "Only the room host may do this (start the match, kick, delete the room).",
  },
  WRONG_PHASE: {
    code: "E2006", status: 409,
    message: "Not allowed in the room's current phase (waiting / PLAYING / ENDED / CLOSED). Allowed phases per command: wsCommands.js and commands/streamCommands.js.",
  },
  NOT_ENOUGH_PLAYERS: {
    code: "E2007", status: 409,
    message: "The match needs at least minPlayer players in the room to start.",
  },
  NOT_IN_ROOM: {
    code: "E2008", status: 404,
    message: "The user (or kick target) is not a player of this room.",
  },
  ALREADY_LEFT: {
    code: "E2009", status: 409,
    message: "The player already left this match.",
  },
  CANNOT_KICK_SELF: {
    code: "E2010", status: 400,
    message: "The host tried to kick themselves (use leave/delete instead).",
  },
  ROOM_CODE_EXHAUSTED: {
    code: "E2011", status: 503,
    message: "No free 6 character room code found after 100 tries (rooms/RoomdbHandler.js). Too many active rooms for the code space.",
  },
  ROOM_ARGS_MISSING: {
    code: "E2012", status: 500,
    message: "A room operation was called without its required arguments (roomId, userId, gameId, ...). A bug in the caller; details list the arguments.",
  },
  PLAYER_LIMITS_INVALID: {
    code: "E2013", status: 422,
    message: "settings.minPlayer/maxPlayer are outside the game's manifest playerConfig or min > max.",
  },
  PRIVATE_ROOM_WITHOUT_HOST: {
    code: "E2014", status: 500,
    message: "A private room was created without a host.",
  },
  UNKNOWN_PLAYER_STATUS: {
    code: "E2015", status: 500,
    message: "RoomManager.setPlayerStatus got a status other than connected / soft_ghost / hard_ghost / left.",
  },
  ROOM_NOT_ROUTABLE: {
    code: "E2016", status: 503,
    message: "The room in redis has no machineId, so the api does not know which game-server machine holds it (room created before machine tracking, or a malformed room).",
  },

  // ── E3xxx matches & actions ───────────────────────────────────────────────
  MATCH_START_FAILED: {
    code: "E3001", status: 503, retryable: true,
    message: "The worker did not start the game (ASSIGN_ROOM timed out or was rejected). The room went back to waiting. Check the worker is running and its log for the room.",
  },
  WORKER_UNAVAILABLE: {
    code: "E3002", status: 503, retryable: true,
    message: "The worker holding this match is down / restarting (missed heartbeats). The action was not sent; retry it with the same sequence after LOADED.",
  },
  NOT_IN_MATCH: {
    code: "E3003", status: 403,
    message: "The action came from a user who is not a player of this match.",
  },
  ACTION_AFTER_LEAVING: {
    code: "E3004", status: 409,
    message: "The action came from a player who already left the match.",
  },
  DUPLICATE_ACTION: {
    code: "E3005", status: 409,
    message: "An action with this sequence (or a lower one) of this player was already processed, eg. an action buffer replayed after a reconnect. Safe to ignore.",
  },
  INVALID_ACTION_PAYLOAD: {
    code: "E3006", status: 400,
    message: "The SEND_ACTION payload failed the game's own actionSchema (games/<game>/<version>/server/index.js). The worker log details have the zod issues.",
  },
  INVALID_ACTION: {
    code: "E3007", status: 422,
    message: "The game rejected the action (InvalidActionError, eg. not your turn). The game's own reason is sent along as `reason`.",
  },
  MATCH_NOT_RUNNING: {
    code: "E3008", status: 409,
    message: "The worker has no running game for this room (already ended, or the worker restarted and the room was not restored yet).",
  },
  GAME_ERROR: {
    code: "E3009", status: 500,
    message: "The game plugin threw an unexpected error (applyAction / onTick / onPlayerConnectionChange / getInitialState). The match was ended with server_error; the worker log has the stack.",
  },
  SNAPSHOT_UNAVAILABLE: {
    code: "E3010", status: 503, retryable: true,
    message: "The full state could not be fetched from the worker (GET_SNAPSHOT failed or timed out). Retry GET_MATCH.",
  },
  ASYNC_MATCH_OVER: {
    code: "E3011", status: 409,
    message: "A move or resign for an async match that is already completed (async/AsyncMoveProcessor.js).",
  },
  ASYNC_STALE_STATE: {
    code: "E3012", status: 409,
    message: "The async move was made against an older version of the match (expectedVersion != version): another move got in first. The client reloads the match and tries again.",
  },
  ASYNC_NOT_YOUR_TURN: {
    code: "E3013", status: 403,
    message: "An async move from a player whose turn it is not (the match's currentTurnUserId).",
  },
  ASYNC_NOT_A_PLAYER: {
    code: "E3014", status: 403,
    message: "An async command for a user who is not a player of the match (or already resigned from it).",
  },

  // ── E4xxx game workers & the main <-> worker bus ─────────────────────────
  BUS_CONFIG_MISSING: {
    code: "E4001", status: 500,
    message: "BusClient created without pub, sub, inChannel or source (bus/BusClient.js).",
  },
  BUS_STOPPED: {
    code: "E4002", status: 503,
    message: "The bus was stopped (shutdown) before a reply to a request arrived.",
  },
  BUS_INVALID_OUTGOING: {
    code: "E4003", status: 500,
    message: "Tried to publish a bus message that fails bus/busSchema.js (wrong kind or field). A bug in the sender.",
  },
  BUS_TIMEOUT: {
    code: "E4004", status: 503, retryable: true,
    message: "A bus request (ASSIGN_ROOM, GET_SNAPSHOT, END_ROOM) got no ACK/NACK in time (3s). The receiving process is down, overloaded, or not subscribed (check WORKER_ID / MACHINE_ID match).",
  },
  BUS_INVALID_INCOMING: {
    code: "E4005", status: 500,
    message: "A bus message was not JSON or failed bus/busSchema.js and was dropped.",
  },
  BUS_NO_HANDLER: {
    code: "E4006", status: 500,
    message: "A bus message kind arrived that the receiving process has no handler for.",
  },
  BUS_REQUEST_REJECTED: {
    code: "E4007", status: 500,
    message: "The other side answered a bus request with a NACK. details.remoteCode is the error it hit.",
  },
  WORKER_ID_MISSING: {
    code: "E4008", status: 500,
    message: "The worker process was started without the WORKER_ID env (set by ecosystem.config.cjs).",
  },
  NO_SNAPSHOT_TO_RESTORE: {
    code: "E4009", status: 500,
    message: "A restarted worker was asked to restore a room but redis has no snapshot (GameRooms:<roomId>), eg. it expired or the worker died before the first save. The match is ended with server_error.",
  },
  ROOM_NOT_ON_WORKER: {
    code: "E4010", status: 409,
    message: "The worker was asked about a room it does not run.",
  },
  WORKER_NOT_BACK: {
    code: "E4011", status: 503,
    message: "A worker stayed down longer than RECOVERY_TIMEOUT_MS (workers/workerTimings.js); its matches were ended with server_error. Check pm2 / the worker's crash log.",
  },
  ROOM_RESTORE_LIMIT: {
    code: "E4012", status: 500,
    message: "The room was restored more than MAX_ROOM_RESTORES times, it probably crashes its worker itself (eg. a game stuck in a loop). The match was ended.",
  },
  TICK_BUDGET_EXCEEDED: {
    code: "E4013", status: 500,
    message: "A tick game's onTick took longer than tickConfig.tickBudgetMs. The game keeps running; repeated overruns mean the game (or the worker) is too slow.",
  },
  SNAPSHOT_WRITE_FAILED: {
    code: "E4014", status: 500,
    message: "The worker could not save a room snapshot to redis. The match continues, but a worker crash now would lose the latest moves.",
  },
  HEARTBEAT_FAILED: {
    code: "E4015", status: 500,
    message: "A worker could not publish its heartbeat. If this keeps happening main will mark the worker down.",
  },
  WORKER_DOWN: {
    code: "E4016", status: 503,
    message: "A worker missed its heartbeats for DOWN_AFTER_MS and was marked down; its players got LOADING.",
  },
  SANDBOX_CAPACITY_REACHED: {
    code: "E4017", status: 503, retryable: true,
    message: "This worker reached its configured sandbox context limit. Retry after a sandbox context is released.",
  },

  // ── E5xxx room commands (api -> redis stream -> game-server) ──────────────
  COMMAND_UNSUPPORTED: {
    code: "E5001", status: 400,
    message: "The stream command is not in commands/streamCommands.js.",
  },
  COMMAND_INVALID_PAYLOAD: {
    code: "E5002", status: 400,
    message: "The stream command payload failed its zod schema in commands/streamCommands.js. The game-server log details have the issues.",
  },
  COMMAND_FAILED: {
    code: "E5003", status: 500,
    message: "A stream command failed for an unexpected reason. The game-server log has the requestId and the cause.",
  },
  COMMAND_STREAM_READ_FAILED: {
    code: "E5004", status: 500,
    message: "The game-server could not read the command streams (gs:commands, gs:commands:<machine>). It retries every second; check the redis connection.",
  },
  COMMAND_REPLY_READ_FAILED: {
    code: "E5005", status: 500,
    message: "The api could not read its reply stream (gs:replies:<instance>). It retries every second; waiting requests answer 202.",
  },
  COMMAND_REQUEST_NOT_FOUND: {
    code: "E5006", status: 404,
    message: "GET /api/commands/:requestId - unknown requestId, the result expired (120s), or it belongs to another user.",
  },
  COMMAND_NOT_WIRED: {
    code: "E5007", status: 500,
    message: "Startup check: a command is enabled in streamCommands.js but has no handler in RoomCommandHandler.js.",
  },
  COMMAND_BAD_REQUEST: {
    code: "E5008", status: 400,
    message: "The api request body is missing a required field (eg. gameId for POST /api/rooms).",
  },

  // ── E6xxx games, plugins & the catalog ────────────────────────────────────
  GAME_NOT_FOUND: {
    code: "E6001", status: 422,
    message: "The gameId is not in the game catalog (src/generated/catalog.json). Check the id, and that build:catalog ran after the game was added.",
  },
  GAME_DISABLED: {
    code: "E6002", status: 422,
    message: "The game is in the catalog but disabled.",
  },
  GAME_VERSION_NOT_FOUND: {
    code: "E6003", status: 422,
    message: "The requested version of the game is not in the catalog (the room is pinned to a version that was removed).",
  },
  PLUGIN_NO_DEFAULT_EXPORT: {
    code: "E6004", status: 500,
    message: "The game's server/index.js has no `export default` plugin class.",
  },
  PLUGIN_CONTRACT_INVALID: {
    code: "E6005", status: 500,
    message: "The game plugin breaks the contract (plugins/PluginValidator.js): missing methods, getExecutionModel() != manifest, no onTick for sync_tick, or no exported actionSchema. details.problems lists them.",
  },
  CATALOG_MISSING: {
    code: "E6006", status: 500,
    message: "src/generated/catalog.json does not exist. Run `pnpm build:catalog` in apps/game-server.",
  },
  MANIFEST_MISSING: {
    code: "E6007", status: 500,
    message: "A game version folder has no manifest.json (build:catalog skips it).",
  },
  MANIFEST_TOO_LARGE: {
    code: "E6008", status: 500,
    message: "manifest.json is larger than the 2000 byte limit (build:catalog skips it).",
  },
  MANIFEST_INVALID: {
    code: "E6009", status: 500,
    message: "manifest.json fails gameCatalogScripts/ManifestSchema.js (build:catalog skips it). details.issues has the zod issues.",
  },
  MANIFEST_VERSION_MISMATCH: {
    code: "E6010", status: 500,
    message: "manifest.version is not the name of its version folder, or the versions of one game folder use different gameIds.",
  },
  SERVER_ENTRY_MISSING: {
    code: "E6011", status: 500,
    message: "A sync_state / sync_tick / async game version has no server/index.js.",
  },
  GAME_ID_DUPLICATE: {
    code: "E6012", status: 500,
    message: "Two game folders use the same gameId; the second one is skipped by build:catalog.",
  },
  GAME_NOT_ASYNC: {
    code: "E6013", status: 422,
    message: "An async match was asked for a game whose manifest executionModel is not \"async\" (sync_state / sync_tick games are played in rooms).",
  },
  GAME_NOT_REALTIME: {
    code: "E6014", status: 422,
    message: "A room was asked for an async game (manifest executionModel \"async\"): async games are played through /api/async-games, not in rooms.",
  },

  PLUGIN_CONTEXT_FAILED: {
    code: "E6015", status: 500,
    message: "A room plugin context failed to load, execute or serialize within its time limit.",
  },
  PLUGIN_CONTEXT_DISPOSED: {
    code: "E6016", status: 500,
    message: "The room plugin context has already been disposed.",
  },
  RELEASE_CHANGED: {
    code: "E6017", status: 409,
    message: "The published game release changed. Reload the matching client before creating a room.",
  },

  // ── E7xxx redis / data layer ──────────────────────────────────────────────
  REDIS_URL_MISSING: {
    code: "E7001", status: 500,
    message: "No redis url configured (REDIS_URL / BUS_REDIS_URL in packages/config/.env).",
  },
  REDIS_WRITE_FAILED: {
    code: "E7002", status: 500,
    message: "Redis did not confirm a write (SET did not return OK).",
  },
  REDIS_ARGS_MISSING: {
    code: "E7003", status: 500,
    message: "A redis repository method was called without its required arguments. A bug in the caller; details list the arguments.",
  },
  REDIS_CONNECTION_ERROR: {
    code: "E7004", status: 500,
    message: "A redis connection reported an error (ioredis reconnects on its own). Check that redis is running and reachable.",
  },
  REDIS_DATA_INVALID: {
    code: "E7005", status: 500,
    message: "A value read from redis could not be parsed / has the wrong shape.",
  },

  // ── E8xxx webrtc transport ────────────────────────────────────────────────
  RTC_DISABLED: {
    code: "E8001", status: 409,
    message: "WebRTC signaling arrived but the transport mode is websocket (packages/config/transport.json `mode` / TRANSPORT_MODE). The client should simply stay on the websocket.",
  },
  RTC_LIB_MISSING: {
    code: "E8002", status: 503,
    message: "The native WebRTC library (node-datachannel, an optional dependency of apps/game-server) could not be loaded: not installed or no prebuilt binary for this platform. Run `pnpm install` in apps/game-server. The websocket keeps working.",
  },
  RTC_SIGNAL_INVALID: {
    code: "E8003", status: 400,
    message: "An RTC_OFFER / RTC_ICE_CANDIDATE / RTC_CLOSE message failed its schema (transports/webrtc/rtcCommands.js). details.issues has the zod issues.",
  },
  RTC_NEGOTIATION_FAILED: {
    code: "E8004", status: 400,
    message: "The client's offer SDP or an ICE candidate was rejected by the WebRTC library (malformed SDP / candidate). The connection stays on the websocket.",
  },
  RTC_CONNECT_TIMEOUT: {
    code: "E8005", status: 504,
    message: "The DataChannel did not open within webrtc.connectTimeoutMs. ICE found no network path (typical behind strict NAT / mobile carriers: add a TURN server to webrtc.iceServers). The connection stays on the websocket.",
  },
  RTC_CONNECTION_FAILED: {
    code: "E8006", status: 503,
    message: "The peer connection went to failed / disconnected. Fast data falls back to the websocket; the client may send a new RTC_OFFER.",
  },
  RTC_CHANNEL_CLOSED: {
    code: "E8007", status: 503,
    message: "The DataChannel closed or reported an error. Fast data falls back to the websocket; the client may send a new RTC_OFFER.",
  },
  RTC_SEND_FAILED: {
    code: "E8008", status: 500,
    message: "Sending over the DataChannel failed or its buffer was over webrtc.maxBufferedBytes (congested). That message went over the websocket instead.",
  },
  RTC_INBOUND_NOT_ALLOWED: {
    code: "E8009", status: 400,
    message: "A message type that is not in webrtc.inboundMessages arrived over the DataChannel and was dropped. Send it over the websocket.",
  },
  RTC_NO_OFFER: {
    code: "E8010", status: 409,
    message: "An ICE candidate arrived before any RTC_OFFER on this socket (or after the peer was closed). Send RTC_OFFER first.",
  },

  // ── E9xxx anything unexpected ─────────────────────────────────────────────
  INTERNAL_ERROR: {
    code: "E9001", status: 500,
    message: "An error that is not in this catalog (a plain Error / bug). The log line has the original message and stack.",
  },

  // ── E91xx dev-kit only ────────────────────────────────────────────────────
  // These codes are only ever returned by the local dev API (packages/dev-kit).
  // They must never appear in the production api (apps/api).
  DEVKIT_UNSUPPORTED: {
    code: "E9101", status: 501,
    message: "This route is intentionally not implemented by the local dev-kit API. Use the full platform API for this feature.",
  },
  DEVKIT_BUILD_FAILED: {code:'E9102',status:422,message:'The local game could not be built or loaded.'},
  DEVKIT_PORT_IN_USE: {code:'E9103',status:409,message:'A required developer-kit port is unavailable.'},
  DEVKIT_UNSUPPORTED_EXECUTION_MODEL: {code:'E9104',status:422,message:'The developer kit supports sync_state, async and singleplayer games; sync_tick is deferred.'},
  DEVKIT_CLIENT_MISSING: {code:'E9105',status:422,message:'Build the shell/client assets or supply --client-url before starting the developer kit.'},
  DEVKIT_INVALID_OPTIONS: {code:'E9106',status:400,message:'Invalid developer-kit options, player count or client URL.'},
  DEVKIT_RUNTIME_FAILED: {code:'E9107',status:500,message:'The local developer runtime could not start or stop cleanly.'},
  DEVKIT_SIMULATION_FAILED: {code:'E9108',status:422,message:'Local simulation exceeded its process budget or the simulation worker failed.'},
  DEVKIT_CONFORMANCE_FAILED: {code:'E9109',status:422,message:'The local game failed a runtime conformance check.'},
  DEVKIT_BOT_UNAVAILABLE: {code:'E9110',status:422,message:'The game needs getLegalActions or a scripted scenario for local simulation.'},
});

// code -> { key, code, status, message, retryable }
export const ERRORS_BY_CODE = (() => {
  const byCode = {};
  for (const [key, entry] of Object.entries(Errors)) {
    if (byCode[entry.code]) {
      throw new Error(`errorCatalog: ${entry.code} is used by both ${byCode[entry.code].key} and ${key}`);
    }
    byCode[entry.code] = Object.freeze({ key, retryable: false, ...entry });
  }
  return Object.freeze(byCode);
})();

// One hosted game: the bridge between the game in its iframe (ConsoleSDK) and the platform.
//
//   game iframe ──postMessage [Opcode, data]──▶ GameSession ──REST──▶ platform api (rooms, tickets)
//        ▲                                          │
//        └──── READY / events / command replies ────┴──socket──▶ game-server (SocketManager:
//                                                                 websocket + optional WebRTC)
//
// The game never touches the network: it calls ConsoleSDK commands (CREATE_ROOM, START_MATCH,
// SEND_ACTION, ...). The shell runs them against the api / game-server and answers in the shapes
// of packages/shared/schema.js (ResponseSchemas / EventSchemas), which ConsoleSDK validates.
// Messages from the game-server are validated with packages/shared/serverSchemas.js first.
//
// No DOM needed here (the iframe window, its origin and the socket factory are passed in), so
// the whole bridge is unit tested (test/unit/shell-host.test.mjs).
import { CommandSchemas, EventSchemas, ResponseSchemas, Opcode, SDK_VERSION } from "@parthgoyal123/console-sdk-shared";
import { parseServerMessage, FrameLaunchSchema } from "@parthgoyal123/console-sdk-shared";

const COMMAND_TIMEOUT_MS = 8000;
const MATCHMAKING_POLL_MS = 2000; // the api says how often in its join answer (pollIntervalMs)
const MATCHMAKING_RETRIES = 3; // failed / expired tickets queued again in a row before giving up
const JOIN_STATE_WAIT_MS = 1000; // MATCH_JOINED waits this long for the initial state

// ROOM_CLOSED reasons the sdk schema accepts; the server's others arrive as DISCONNECTED
const SDK_ROOM_CLOSED_REASONS = new Set(["host_left", "inactivity", "match_ended", "server_shutdown"]);
const SDK_MATCH_ENDED_REASONS = new Set(["completed", "forfeit", "timeout", "server_error"]);

// platform error codes -> the sdk's error codes (packages/shared/error.js) where one fits
const SDK_ERROR_FOR = {
  E2001: "ROOM_NOT_FOUND",
  E2002: "ROOM_FULL",
  E2003: "GAME_ALREADY_STARTED",
  E2006: "GAME_ALREADY_STARTED",
  E2008: "PLAYER_NOT_IN_ROOM",
  E3008: "GAME_NOT_STARTED",
  E3007: "INVALID_MOVE",
};

export class ShellError extends Error {
  constructor(code, message, { retryable = false, category = "APPLICATION" } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.category = category;
  }
}

// an api profile (own PlayerProfile or someone's PublicProfile) in the sdk's PlayerProfileSchema
function toSdkProfile(userId, p) {
  return {
    userId,
    displayName: p.displayName || p.username || `player-${userId.slice(0, 4)}`,
    isGuest: Boolean(p.isGuest),
    avatarUrl: typeof p.avatarUrl === "string" && /^https?:\/\//.test(p.avatarUrl) ? p.avatarUrl : null,
    level: Number.isInteger(p.level) && p.level >= 0 ? p.level : 0,
    equippedCosmetics: p.equippedCosmetics ?? {},
    gameData: p.gameData ?? {},
  };
}

const randomHex = (bytes) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomUuid = () => {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

export class GameSession {
  /**
   * @param {object} o
   * @param {{gameId, name, url}} o.game          the hosted game (games.js)
   * @param {{id, email}} o.user                  the logged-in platform user
   * @param {object} o.api                        platformApi.js (rooms: createRoom, ticket, leaveRoom, kick;
   *                                              getUser, energy, inviteToRoom, startSession, endSession)
   * @param {(opts) => SocketManager} o.createSocket
   * @param {"websocket"|"webrtc"} [o.transport]  the player's choice (switchable any time)
   * @param {string|null} [o.roomCode]            opened from a room invite (passed to the game's url)
   * @param {(status) => void} [o.onStatus]       for the shell's ui (connection, transport, ping)
   */
  constructor({ game, user, api, createSocket, transport = "webrtc", iceConfig = null, roomCode = null, resumeRoomCode = null, onReleaseChanged = null, onRoomBound = () => {}, onStatus = () => {}, log = console }) {
    this.onRoomBound=onRoomBound;
    this.disposed=false;
    this.joiningRoom=null;
    this.resumeRoomCode=resumeRoomCode;
    this.onReleaseChanged=onReleaseChanged;
    this.game = game;
    this.roomCode = roomCode; // opened from an invite: the game reads it from its url and joins
    this.user = user;
    this.api = api;
    this.createSocket = createSocket;
    this.transport = transport;
    this.iceConfig = iceConfig;
    this.onStatus = onStatus;
    this.log = log;

    this.frameId = randomUuid();
    this.token = randomHex(24);
    this.frameWindow = null; // bound by the first valid HANDSHAKE (frameId + token from launchUrl)
    this.gameOrigin = new URL(game.url).origin;
    this.ready = false;

    this.socket = null;
    this.room = null; // the game-server's room (serverSchemas ServerRoomSchema)
    this.match = null; // { matchId, playerIds, startedAt, announced }
    this.latestState = null;
    this.closeReason = null;
    this.loadingSince = null;
    this.playSessionId = null; // the open singleplayer run (START_SESSION .. END_SESSION)
    this.matchmaking = null; // { ticketId, criteria, retries, timer } while queued
    this.waiters = new Map(); // key -> { resolve, reject, timer }
    this.errorable = []; // keys of commands a server ERROR may belong to (oldest first)
    this.status = { connection: "idle", rtc: "off", via: null, ping: null };
  }

  // ---------------------------------------------------------------- the frame
  launchUrl() {
    const launch = FrameLaunchSchema.parse({ frameId: this.frameId, token: this.token, roomCode: this.roomCode });
    const url = new URL(this.game.url);
    url.searchParams.set("frameId", launch.frameId);
    url.searchParams.set("token", launch.token);
    if (launch.roomCode) url.searchParams.set("roomCode", launch.roomCode);
    return url.toString();
  }

  async #ensureRelease(reply,roomCode) {
    if(this.disposed)throw new ShellError('SOCKET_DISCONNECTED','Game view closed');
    if(!this.game.releaseId)return;
    if(!reply.release || reply.release.gameId!==this.game.gameId)throw new ShellError('RELEASE_MISMATCH','Missing or mismatched room release');
    if(reply.release.releaseId===this.game.releaseId)return;
    if(!this.onReleaseChanged)throw new ShellError('RELEASE_MISMATCH','Load the room client before joining');
    this.onReleaseChanged(reply.release,{roomCode,autoJoin:true});
    throw new ShellError('RELEASE_SWITCHED','Loading the matching room client');
  }

  // window "message" events: only from the game's origin, as [opcode, data]. The first valid
  // HANDSHAKE (it can arrive before the iframe's load event) binds the frame; after that only
  // that frame is listened to.
  handleWindowMessage(event) {
    if(this.disposed)return;
    if (event.origin !== this.gameOrigin) return;
    if (!Array.isArray(event.data) || event.data.length !== 2) return;
    const [opcode, data] = event.data;
    if (!this.frameWindow) {
      if (opcode !== Opcode.HANDSHAKE || data?.frameId !== this.frameId || data?.token !== this.token) return;
      this.frameWindow = event.source;
    }
    if (event.source !== this.frameWindow) return;
    if (opcode === Opcode.HANDSHAKE) this.#handshake(data);
    else if (opcode === Opcode.FRAME) this.#command(data);
    else if (opcode === Opcode.CLOSE) this.dispose("game closed");
  }

  #post(message) {
    try {
      this.frameWindow?.postMessage([Opcode.FRAME, message], this.gameOrigin);
    } catch (err) {
      this.log.error("[shell] posting to the game failed", err);
    }
  }

  // an sdk event, validated against the sdk's own schema first (a mismatch is a shell bug)
  #emit(evt, data) {
    const schema = EventSchemas[evt];
    if (schema) {
      const checked = schema.safeParse(data);
      if (!checked.success) {
        this.log.error(`[shell] ${evt} does not match EventSchemas.${evt}`, checked.error.issues);
        return;
      }
    }
    if (this.ready) this.#post({ evt, data });
  }

  #handshake(data) {
    const parsed = CommandSchemas.HANDSHAKE.safeParse(data);
    if (!parsed.success) return this.log.warn("[shell] invalid handshake", parsed.error.issues);
    const { frameId, token, clientId } = parsed.data;
    // the frame proves it is the one we launched (the secret was only in its url)
    if (frameId !== this.frameId || token !== this.token) return this.log.warn("[shell] handshake for another frame, ignored");
    if (clientId !== this.game.gameId) this.log.warn(`[shell] the game says it is ${clientId}, launched ${this.game.gameId}`);
    this.ready = true;
    this.#emit("READY", {
      sessionId: this.frameId,
      player: this.#profile(this.user.id),
      serverTime: Date.now(),
      sdkVersion: parsed.data.sdkVersion ?? SDK_VERSION,
    });
    if(this.resumeRoomCode) {
      const roomCode=this.resumeRoomCode;this.resumeRoomCode=null;
      this.#handlers.JOIN_ROOM({roomCode}).then(()=>{
        this.#emit('ROOM_JOINED',{roomId:this.room.roomId,player:this.#profile(this.user.id),timestamp:Date.now()});
        this.#emitRoomState();
      }).catch(err=>this.log.warn('[shell] release handoff join failed',err));
    }
  }

  // ---------------------------------------------------------------- commands (game -> shell)
  async #command(frame) {
    const { cmd, args, nonce } = frame ?? {};
    if (typeof cmd !== "string" || typeof nonce !== "string") return;
    const reply = (data, error = null) => this.#post({ cmd, nonce, data, error });
    if (!this.ready) return reply(null, { code: "NOT_READY", message: "handshake first", category: "PROTOCOL", retryable: false });

    const schema = CommandSchemas[cmd];
    const handler = this.#handlers[cmd];
    if (!schema || !handler) {
      return reply(null, { code: "UNKNOWN_COMMAND", message: `${cmd} is not supported by this shell`, category: "PROTOCOL", retryable: false });
    }
    const input = schema.safeParse(args ?? {});
    if (!input.success) {
      return reply(null, { code: "INVALID_SCHEMA", message: input.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", "), category: "PROTOCOL", retryable: false });
    }
    try {
      const data = await handler(input.data);
      const out = ResponseSchemas[cmd]?.safeParse(data);
      if (out && !out.success) {
        this.log.error(`[shell] ${cmd} reply does not match ResponseSchemas.${cmd}`, out.error.issues);
        return reply(null, { code: "INVALID_SCHEMA", message: "the shell built an invalid reply", category: "PROTOCOL", retryable: false });
      }
      reply(out ? out.data : data);
    } catch (err) {
      if(['E6017','RELEASE_CHANGED'].includes(err.code) && this.onReleaseChanged && this.api.getRelease) {
        try {
          const release=await this.api.getRelease(this.game.gameId);
          this.onReleaseChanged(release,{roomCode:null,autoJoin:false});
        } catch(refreshError) {this.log.warn('[shell] release refresh failed',refreshError);}
      }
      const e = err instanceof ShellError ? err : new ShellError("SHELL_ERROR", String(err?.message ?? err));
      reply(null, { code: e.code, message: e.message, category: e.category, retryable: e.retryable });
    }
  }

  #handlers = {
    // the platform profile (apps/api); falls back to the login's own when the api has none
    GET_USER: async () => {
      const own = await this.api.getUser?.();
      if (own) this.#profiles.set(this.user.id, toSdkProfile(this.user.id, own));
      return { player: this.#profile(this.user.id) };
    },

    ENERGY_STATUS: async () => this.api.energy(),

    // invite a friend into the room the player is in (a single-use room invite)
    SEND_INVITE: async ({ friendUserId }) => {
      if (!this.room) throw new ShellError("PLAYER_NOT_IN_ROOM", "join or create a room before inviting");
      const { invite } = await this.api.inviteToRoom(this.room.roomId, friendUserId);
      return { success: true, ...(invite?.id ? { inviteId: invite.id } : {}) };
    },

    // singleplayer runs: the api stamps the start, so the duration can't be inflated by the game
    START_SESSION: async () => {
      // a run still open was walked away from
      if (this.playSessionId) this.#abandonPlaySession();
      const started = await this.api.startSession(this.game.gameId,this.game.releaseId);
      this.playSessionId = started.sessionId;
      return started;
    },

    // public matchmaking: the api queues the player; the shell polls until matched, then joins
    // the room like JOIN_ROOM and tells the game with ROOM_JOINED + ROOM_STATE_UPDATE
    START_MATCHMAKING: async ({ criteria }) => {
      if (this.matchmaking) return { ticketId: this.matchmaking.ticketId, estimatedWaitSeconds: null };
      this.#assertNoRoom();
      const ticket = await this.api.startMatchmaking(this.game.gameId, criteria ?? null);
      this.matchmaking = { ticketId: ticket.ticketId, criteria: criteria ?? null, retries: 0, timer: null };
      this.#pollMatchmaking(ticket.pollIntervalMs ?? MATCHMAKING_POLL_MS);
      return { ticketId: ticket.ticketId, estimatedWaitSeconds: ticket.estimatedWaitSeconds ?? null };
    },

    CANCEL_MATCHMAKING: async () => {
      if (!this.matchmaking) return { success: false };
      const { ticketId } = this.matchmaking;
      this.#stopMatchmaking();
      return this.api.cancelMatchmaking(ticketId); // success false: it was matched already
    },

    END_SESSION: async (args) => {
      if (!this.playSessionId) throw new ShellError("SESSION_NOT_FOUND", "no session in progress: call startSession first");
      // on failure the id is kept so the game can retry; the api expires it if it never does
      const ended = await this.api.endSession(this.playSessionId, args);
      this.playSessionId = null;
      return ended;
    },

    CREATE_ROOM: async () => {
      this.#assertNoRoom();
      const created = await this.api.createRoom(this.game.gameId,this.game.releaseId);
      await this.#ensureRelease(created,created.roomId);
      await this.#connect(created.roomId, created.wsAuthUrl);
      return { roomId: this.room.roomId, roomCode: this.room.roomId, isPrivate: this.room.isPrivate ?? true };
    },

    JOIN_ROOM: async ({ roomCode }) => {
      const code = roomCode.trim().toUpperCase();
      if(this.joiningRoom) {
        if(this.joiningRoom.code===code)return this.joiningRoom.promise;
        throw new ShellError('GAME_ALREADY_STARTED','Another room join is in progress');
      }
      this.#assertNoRoom();
      const promise=(async()=>{
        const ticket = await this.api.ticket(code);
        await this.#ensureRelease(ticket,code);
        await this.#connect(code, ticket.wsAuthUrl);
        if (this.room.gameId !== this.game.gameId) {
          await this.#leave();
          throw new ShellError("ROOM_NOT_FOUND", `room ${code} is for another game`);
        }
        return this.#roomReply();
      })();
      this.joiningRoom={code,promise};
      try{return await promise;}
      finally{if(this.joiningRoom?.promise===promise)this.joiningRoom=null;}
    },

    GET_ROOM_STATE: async () => {
      if (!this.room) throw new ShellError("PLAYER_NOT_IN_ROOM", "not in a room");
      return { ...this.#roomReply(), matchInProgress: this.room.phase === "PLAYING" };
    },

    LEAVE_ROOM: async () => {
      if (!this.room) return { success: true };
      await this.#leave();
      return { success: true };
    },

    KICK_PLAYER: async ({ targetUserId, reason }) => {
      if (!this.room) throw new ShellError("PLAYER_NOT_IN_ROOM", "not in a room");
      await this.api.kick(this.room.roomId, targetUserId, reason);
      return { success: true, kickedUserId: targetUserId };
    },

    START_MATCH: async () => {
      if (!this.room) throw new ShellError("PLAYER_NOT_IN_ROOM", "not in a room");
      const joined = this.#waitFor("match", { errorable: true });
      this.#sendServer("START_MATCH", {});
      const match = await joined;
      return { matchId: match.matchId };
    },

    SEND_ACTION: async ({ actionId, payload, sequence }) => {
      if (!this.match) throw new ShellError("GAME_NOT_STARTED", "no match running");
      const result = this.#waitFor(`action:${sequence}`, { timeoutMs: 9000 });
      this.socket.send({ type: "SEND_ACTION", sequence, timestamp: Date.now(), data: { actionId, sequence, payload } });
      const sent = performance.now();
      const r = await result;
      this.#status({ ping: Math.round(performance.now() - sent) });
      return r.accepted
        ? { accepted: true, sequence: r.sequence }
        : { accepted: false, sequence: r.sequence, errorCode: r.errorCode, ...(r.reason ? { reason: r.reason } : {}) };
    },

    LEAVE_MATCH: async () => {
      if (!this.match) return { success: true };
      const left = this.#waitFor("left", { errorable: true });
      this.#sendServer("LEAVE_MATCH", {});
      await left;
      return { success: true };
    },

    GET_MATCH: async () => {
      if (!this.match) throw new ShellError("GAME_NOT_STARTED", "no match running");
      const snap = this.#waitFor("snapshot", { errorable: true });
      this.#sendServer("GET_MATCH", {});
      const state = await snap;
      return {
        matchId: this.match.matchId,
        players: this.match.playerIds.map((id) => this.#profile(id)),
        currentState: state.gameState,
        startedAt: this.match.startedAt,
      };
    },
  };

  #pollMatchmaking(intervalMs) {
    const mm = this.matchmaking;
    if (!mm) return;
    mm.timer = setTimeout(async () => {
      if (this.matchmaking !== mm) return; // cancelled meanwhile
      let r;
      try {
        r = await this.api.pollMatchmaking(mm.ticketId);
      } catch (err) {
        this.log.warn("[shell] matchmaking poll failed, retrying", err);
        return this.#pollMatchmaking(intervalMs);
      }
      if (this.matchmaking !== mm) return;
      if (r.status === "waiting") return this.#pollMatchmaking(intervalMs);
      if (r.status === "matched") return this.#joinMatched(r);
      if (r.status === "cancelled") return this.#stopMatchmaking();
      // failed (the room could not be created) or expired (polls stopped, e.g. a background tab)
      this.log.warn(`[shell] matchmaking ${r.status}${r.code ? ` (${r.code})` : ""}`);
      if (++mm.retries > MATCHMAKING_RETRIES) return this.#stopMatchmaking();
      try {
        const again = await this.api.startMatchmaking(this.game.gameId, mm.criteria);
        mm.ticketId = again.ticketId;
      } catch (err) {
        this.log.warn("[shell] could not queue again", err);
      }
      this.#pollMatchmaking(intervalMs);
    }, intervalMs);
  }

  async #joinMatched({ roomId, wsAuthUrl, release }) {
    // matchmaking stays set until the room is joined, so CREATE_ROOM / JOIN_ROOM stay refused
    clearTimeout(this.matchmaking.timer);
    try {
      if (this.room) return this.log.warn(`[shell] matched into ${roomId} while already in ${this.room.roomId}, not joining`);
      await this.#ensureRelease({release},roomId);
      await this.#connect(roomId, wsAuthUrl);
    } catch (err) {
      return this.log.warn("[shell] could not join the matched room", err);
    } finally {
      this.matchmaking = null;
    }
    this.#emit("ROOM_JOINED", { roomId: this.room.roomId, player: this.#profile(this.user.id), timestamp: Date.now() });
    this.#emitRoomState();
  }

  #stopMatchmaking() {
    clearTimeout(this.matchmaking?.timer);
    this.matchmaking = null;
  }

  // best effort, never throws: the run is recorded as not completed
  #abandonPlaySession() {
    const id = this.playSessionId;
    this.playSessionId = null;
    this.api.endSession(id, { completed: false }).catch((err) => this.log.warn("[shell] could not close an abandoned run", err));
  }

  #assertNoRoom() {
    if(this.joiningRoom)throw new ShellError('GAME_ALREADY_STARTED','A room join is in progress');
    if (this.room) throw new ShellError("GAME_ALREADY_STARTED", `already in room ${this.room.roomId}: leave it first`);
    if (this.matchmaking) throw new ShellError("GAME_ALREADY_STARTED", "looking for a match: cancel matchmaking first");
  }

  #roomReply() {
    return {
      roomId: this.room.roomId,
      roomCode: this.room.roomId,
      hostId: this.room.host,
      players: this.room.players.map((p) => this.#profile(p.playerId)),
    };
  }

  // ---------------------------------------------------------------- the socket (shell -> game-server)
  async #connect(roomId, wsAuthUrl) {
    if(this.disposed)throw new ShellError('SOCKET_DISCONNECTED','Game view closed');
    this.expectedRoomId = roomId;
    this.wsBase = wsAuthUrl.slice(0, wsAuthUrl.indexOf("/ws?"));
    const joined = this.#waitFor("room", { errorable: true });
    this.socket = this.createSocket({
      wsUrl: wsAuthUrl,
      onMessage: (msg, via) => this.#onServer(msg, via),
      onStateChange: (connection) => this.#status({ connection }),
      webrtc: true,
      rtcOptions: {
        enabled: this.transport === "webrtc",
        onStateChange: (rtc) => this.#status({ rtc }),
        ...(this.iceConfig ? { iceServers: this.iceConfig.iceServers, rtcConfig: { iceTransportPolicy: this.iceConfig.iceTransportPolicy } } : {}),
      },
    });
    this.socket.connect(null);
    try {
      await joined;
      this.onRoomBound(roomId);
    } catch (err) {
      this.socket.disconnect();
      this.socket = null;
      throw err;
    }
  }

  async #leave() {
    this.onRoomBound(null);
    const roomId = this.room?.roomId;
    this.socket?.disconnect();
    this.socket = null;
    this.room = null;
    this.match = null;
    this.latestState = null;
    this.#rejectAll(new ShellError("PLAYER_NOT_IN_ROOM", "left the room"));
    if (roomId) await this.api.leaveRoom(roomId).catch((err) => this.log.warn("[shell] leave room", err));
    this.#status({ connection: "idle", rtc: "off", via: null });
  }

  #sendServer(type, data) {
    this.socket.send({ type, sequence: 0, timestamp: Date.now(), data });
  }

  setTransport(mode) {
    this.transport = mode;
    this.socket?.setWebrtc(mode === "webrtc");
  }

  // ---------------------------------------------------------------- server messages -> sdk events
  #onServer(message, via) {
    if (message?.__internal) return this.#onInternal(message);
    const parsed = parseServerMessage(message);
    if (!parsed.valid) return this.log.warn(`[shell] invalid ${parsed.type} from the game-server: ${parsed.error}`);
    const { type, data } = parsed;
    const room = data?.roomId ?? data?.matchId;
    if (room && this.expectedRoomId && room !== this.expectedRoomId) return; // another room of this user

    switch (type) {
      case "HANDSHAKE_COMPLETE":
        // a dropped connection comes back with the reassumption token (the ticket was single use)
        this.socket.wsUrl = `${this.wsBase}/ws?resume=${data.reassumptionToken}`;
        break;
      case "ROOM_JOINED":
        this.room = data.room;
        this.#loadProfiles(data.room.players.map((p) => p.playerId));
        this.#resolve("room", data.room);
        if (data.room.phase === "PLAYING" && !this.match) {
          // (re)joined a running match: the snapshot that follows starts it for the game
          this.match = { matchId: data.room.roomId, playerIds: data.room.players.map((p) => p.playerId), startedAt: data.room.gameStartedAt ?? Date.now(), announced: false };
        }
        break;
      case "ROOM_PLAYER_JOINED":
        this.room = data.room;
        this.#loadProfiles([data.userId]);
        this.#emit("ROOM_PLAYER_JOINED", { roomId: data.roomId, player: this.#profile(data.userId), timestamp: data.timestamp });
        this.#emitRoomState();
        break;
      case "ROOM_PLAYER_LEFT":
        this.#dropPlayer(data.userId);
        this.#emit("ROOM_PLAYER_LEFT", { roomId: data.roomId, player: this.#ref(data.userId), reason: "voluntary", newHostId: null, timestamp: data.timestamp });
        this.#emitRoomState();
        break;
      case "ROOM_PLAYER_KICKED":
        this.#dropPlayer(data.userId);
        this.#emit("ROOM_PLAYER_KICKED", { roomId: data.roomId, kickedPlayer: this.#ref(data.userId), kickedBy: this.room?.host ?? "", ...(data.reason ? { reason: data.reason } : {}), timestamp: data.timestamp });
        this.#emitRoomState();
        break;
      case "ROOM_CLOSED":
        this.closeReason = data.reason;
        if (SDK_ROOM_CLOSED_REASONS.has(data.reason)) this.#emit("ROOM_CLOSED", { roomId: data.roomId, reason: data.reason, timestamp: data.timestamp });
        // other reasons (deleted_by_host) reach the game as DISCONNECTED with the reason text
        break;
      case "MATCH_JOINED":
        if (this.room) this.room = { ...this.room, phase: "PLAYING" };
        this.match = { matchId: data.matchId, playerIds: data.playerIds, startedAt: data.startedAt ?? Date.now(), announced: false };
        this.#resolve("match", data);
        // the game gets MATCH_JOINED together with its initial state (the next state update)
        this.match.timer = setTimeout(() => this.#announceMatch(null), JOIN_STATE_WAIT_MS);
        break;
      case "MATCH_STATE_UPDATE":
        this.latestState = data;
        this.#status({ via });
        if (!this.match) {
          this.match = { matchId: data.matchId, playerIds: (this.room?.players ?? []).map((p) => p.playerId), startedAt: Date.now(), announced: false };
        }
        if (!this.match.announced) this.#announceMatch(data.gameState);
        if (data.snapshot) this.#resolve("snapshot", data);
        this.#emit("MATCH_STATE_UPDATE", { matchId: data.matchId, sequence: data.sequence, gameState: data.gameState, timestamp: data.timestamp });
        break;
      case "ACTION_RESULT":
        this.#resolve(`action:${data.sequence}`, data);
        break;
      case "MATCH_LEFT":
        this.#resolve("left", data);
        break;
      case "MATCH_ENDED":
        if (this.match) clearTimeout(this.match.timer);
        if (this.room) this.room = { ...this.room, phase: "ENDED" };
        this.#emit("MATCH_ENDED", {
          matchId: data.matchId,
          reason: SDK_MATCH_ENDED_REASONS.has(data.reason) ? data.reason : "completed",
          result: data.result ?? null,
          endedAt: data.endedAt,
        });
        this.match = null;
        break;
      case "PLAYER_LEFT":
        this.#emit("PLAYER_LEFT", { player: this.#ref(data.userId), reason: data.reason === "disconnect" ? "disconnect" : "voluntary", timestamp: data.timestamp });
        break;
      case "PLAYER_CONNECTION_LOST":
      case "PLAYER_CONNECTION_RESTORED":
        this.#emit(type, { roomId: data.roomId, userId: data.userId, timestamp: data.timestamp });
        break;
      case "LOADING":
        this.loadingSince = Date.now();
        this.#emit("LOADING", { reason: data.reason });
        break;
      case "LOADED":
        this.#emit("LOADED", { durationMs: this.loadingSince ? Date.now() - this.loadingSince : 0 });
        this.loadingSince = null;
        break;
      case "ERROR": {
        // not tied to a request by the server: it belongs to the oldest command still waiting
        const key = this.errorable.shift();
        const text = `${data.code}: the game-server refused it`;
        if (key) this.#reject(key, new ShellError(SDK_ERROR_FOR[data.code] ?? data.code, text));
        else this.log.warn(`[shell] game-server error ${data.code}`);
        break;
      }
      default:
        break; // eg. signaling, handled inside the sdk
    }
  }

  #announceMatch(initialState) {
    const m = this.match;
    if (!m || m.announced) return;
    m.announced = true;
    clearTimeout(m.timer);
    this.#emit("MATCH_JOINED", {
      matchId: m.matchId,
      players: m.playerIds.map((id) => this.#profile(id)),
      startedAt: m.startedAt,
      initialState,
    });
  }

  #onInternal({ type, data }) {
    if (type === "RECONNECTING") {
      this.#emit("RECONNECTING", { attempt: data.attempt, maxAttempts: data.maxAttempts });
    } else if (type === "DISCONNECTED") {
      const reason = this.closeReason ?? data.reason ?? "disconnected";
      this.#emit("DISCONNECTED", { code: data.code ?? 1006, reason, canReconnect: false });
      this.#rejectAll(new ShellError("SOCKET_DISCONNECTED", `disconnected (${reason})`, { category: "NETWORK" }));
      this.room = null;
      this.match = null;
    }
  }

  #emitRoomState() {
    if (!this.room) return;
    this.#emit("ROOM_STATE_UPDATE", { roomId: this.room.roomId, hostId: this.room.host ?? "", players: this.room.players.map((p) => this.#profile(p.playerId)) });
  }

  #dropPlayer(userId) {
    if (this.room) this.room = { ...this.room, players: this.room.players.filter((p) => p.playerId !== userId) };
  }

  // ---------------------------------------------------------------- players
  // profiles come from the api (own: GET /api/users/getUser, others: their public profile) and
  // are cached per session. Until one has arrived the player shows as the login name (own) or a
  // short id; when profiles arrive the game gets a fresh ROOM_STATE_UPDATE with them.
  #profile(userId) {
    const known = this.#profiles.get(userId);
    if (known) return known;
    const me = userId === this.user.id;
    return {
      userId,
      displayName: me ? this.user.email.split("@")[0] : `player-${userId.slice(0, 4)}`,
      isGuest: false,
      avatarUrl: null,
      level: 0,
      equippedCosmetics: {},
      gameData: {},
    };
  }

  #profiles = new Map(); // userId -> PlayerProfile (sdk shape)
  #profileLoads = new Set(); // userIds being fetched

  // fetches the profiles not known yet; never throws (the short fallback stays)
  #loadProfiles(userIds) {
    const missing = [...new Set(userIds)].filter((id) => !this.#profiles.has(id) && !this.#profileLoads.has(id));
    if (!missing.length) return;
    for (const id of missing) this.#profileLoads.add(id);
    Promise.all(
      missing.map(async (id) => {
        try {
          const p = id === this.user.id ? await this.api.getUser?.() : await this.api.getPublicProfile?.(id);
          if (p) this.#profiles.set(id, toSdkProfile(id, p));
          return Boolean(p);
        } catch (err) {
          this.log.warn(`[shell] profile of ${id} not loaded`, err);
          return false;
        } finally {
          this.#profileLoads.delete(id);
        }
      }),
    ).then((loaded) => {
      if (loaded.some(Boolean)) this.#emitRoomState();
    });
  }

  #ref(userId) {
    const { displayName } = this.#profile(userId);
    return { userId, displayName };
  }

  // ---------------------------------------------------------------- waiting for the server
  #waitFor(key, { timeoutMs = COMMAND_TIMEOUT_MS, errorable = false } = {}) {
    this.#reject(key, new ShellError("REQUEST_TIMEOUT", "replaced by a newer request"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#reject(key, new ShellError("REQUEST_TIMEOUT", `${key}: no answer from the game-server`, { retryable: true, category: "NETWORK" })), timeoutMs);
      this.waiters.set(key, { resolve, reject, timer });
      if (errorable) this.errorable.push(key);
    });
  }

  #settle(key) {
    const w = this.waiters.get(key);
    if (!w) return null;
    clearTimeout(w.timer);
    this.waiters.delete(key);
    this.errorable = this.errorable.filter((k) => k !== key);
    return w;
  }

  #resolve(key, value) {
    this.#settle(key)?.resolve(value);
  }

  #reject(key, error) {
    this.#settle(key)?.reject(error);
  }

  #rejectAll(error) {
    for (const key of [...this.waiters.keys()]) this.#reject(key, error);
  }

  #status(patch) {
    this.status = { ...this.status, ...patch };
    this.onStatus(this.status);
  }

  dispose(reason = "shell closed the game") {
    if(this.disposed)return;
    this.disposed=true;
    this.#rejectAll(new ShellError("SOCKET_DISCONNECTED", reason));
    if (this.playSessionId) this.#abandonPlaySession();
    if (this.matchmaking) {
      const { ticketId } = this.matchmaking;
      this.#stopMatchmaking();
      this.api.cancelMatchmaking(ticketId).catch(() => {}); // it also expires once polls stop
    }
    if (this.match) clearTimeout(this.match.timer);
    this.socket?.disconnect();
    this.socket = null;
    try {
      this.frameWindow?.postMessage([Opcode.CLOSE, { reason }], this.gameOrigin);
    } catch {
      // the frame is gone already
    }
    this.frameWindow = null;
  }
}

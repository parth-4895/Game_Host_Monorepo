import {
  CommandSchemas,
  EventSchemas,
  ResponseSchemas,
  CommandTimeout,
  Opcode,
  PlatformEvent,
  Command,
  SDK_VERSION,
  SDKErrorCode,
} from "@parthgoyal123/console-sdk-shared";
import { ConsoleSDKError } from "./consoleSDKError.js";

export class ConsoleSDK {
  // ── Class Fields (Correctly initialized in JS) ────────────
  SDKVERSION = SDK_VERSION;
  source = null;
  frameId = null;
  clientId = null;
  roomCode = null;
  launchToken = null;
  sourceOrigin = null;
  isReady = false;

  // Private fields must be declared inside the class
  #pendingCommands = new Map();
  #eventListeners = new Map();
  #readyData = null;
  #boundHandleMessage = this.handleMessage.bind(this);

  // ─────────────────────────────────────────────────────────
  constructor(clientId) {
    this.isReady = false;
    this.clientId = clientId;

    if (typeof window === "undefined") {
      this.frameId = "";
      this.roomCode = "";
      return;
    }

    const params = new URLSearchParams(window.location.search);

    // The shell puts these on the iframe URL (see apps/shell buildFrameUrl).
    // No auth token: the shell calls the backend with its own login, so the
    // game never holds the player's credentials.
    this.frameId = params.get("frameId") ?? params.get("frame_id"); // Added fallback for both casings
    this.roomCode = params.get("roomCode") ?? params.get("room_code");
    // Per-frame launch secret, echoed in the HANDSHAKE when the shell sets one.
    this.launchToken = params.get("token");
    if (!this.frameId) {
      console.warn("[ConsoleSDK] No frameId in the URL; was this page opened by the shell?");
    }

    this.source = window.parent !== window ? window.parent : window.opener;
    // Using "*" is fine during dev; in production set this to your shell's origin.
    this.sourceOrigin = document.referrer ? new URL(document.referrer).origin : "*";

    // Replaced duplicate listeners with the correctly bound version
    window.addEventListener("message", this.#boundHandleMessage);
    
    this.handshake();
  }

  // ── Public Event API ───────────────────────────────────────
  on(eventName, listener) {
    if (!this.#eventListeners.has(eventName)) {
      this.#eventListeners.set(eventName, new Set());
    }
    this.#eventListeners.get(eventName).add(listener);

    return () => this.#eventListeners.get(eventName)?.delete(listener);
  }

  off(eventName, listener) {
    if (!this.#eventListeners.has(eventName)) {
      return;
    }
    this.#eventListeners.get(eventName)?.delete(listener);
  }

  ready() {
    if (this.isReady) return Promise.resolve(this.#readyData);

    return new Promise((resolve) => {
      this.#once(PlatformEvent.READY, resolve);
    });
  }

  close(reason = "SDK closed") {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", this.#boundHandleMessage);
    }
    for (const [nonce, pending] of this.#pendingCommands) {
      clearTimeout(pending.timeoutId);
      pending.reject(new ConsoleSDKError({ code: SDKErrorCode.SOCKET_DISCONNECTED, message: reason }));
    }
    this.#pendingCommands.clear();
    this.#eventListeners.clear();
    this.isReady = false;
  }

  // ── Internal Logistics ─────────────────────────────────────
  handshake() {
    const handshakePayload = {
      v: 1,
      frameId: this.frameId,
      clientId: this.clientId,
      roomCode: this.roomCode,
      sdkVersion: this.SDKVERSION,
      ...(this.launchToken ? { token: this.launchToken } : {}),
    };

    const result = CommandSchemas.HANDSHAKE.safeParse(handshakePayload);

    if (result.success) {
      const validated = result.data;
      this.source?.postMessage([Opcode.HANDSHAKE, validated], this.sourceOrigin);
      console.log("[ConsoleSDK] Handshake Valid");
    } else {
      console.error("[ConsoleSDK] Handshake Validation failed:", result.error.issues);
    }
  }

  handleMessage(event) {
    if (this.sourceOrigin !== "*" && event.origin !== this.sourceOrigin) return;
    if (event.source !== this.source) return;

    const tuple = event.data;
    if (!Array.isArray(tuple) || tuple.length < 2) return;

    const [opcode, data] = tuple;

    // Fixed magic numbers back to Opcodes to match your imports safely
    switch (opcode) {
      case Opcode.HANDSHAKE: break;
      case Opcode.FRAME: this.handleFrame(data); break;
      case Opcode.CLOSE: this.close(data?.reason ?? "Shell closed connection"); break;
      default: console.warn("[ConsoleSDK] Unknown opcode:", opcode);
    }
  }

  handleFrame(data) {
    if (!data || typeof data !== "object") return;

    // Fixed undeclared 'evt' variable and added early return
    if (data.evt) {
      this.#dispatchEvent(data.evt, data.data);
      return; 
    }

    const pending = this.#pendingCommands.get(data.nonce);
    if (!pending) return; // already timed out or duplicate reply

    clearTimeout(pending.timeoutId);
    this.#pendingCommands.delete(data.nonce);

    if (data.error) {
      pending.reject(new ConsoleSDKError({
        code: data.error.code ?? SDKErrorCode.SERVER_ERROR,
        message: data.error.message ?? "Unknown shell error",
        cause: data.error,
      }));
      return;
    }

    const schema = ResponseSchemas[data.cmd];
    if (schema) {
      const result = schema.safeParse(data.data);
      if (!result.success) {
        pending.reject(new ConsoleSDKError({
          code: SDKErrorCode.INVALID_SCHEMA,
          message: `[ConsoleSDK] Invalid response for ${data.cmd}`,
          cause: result.error.issues,
        }));
        return;
      }
      pending.resolve(result.data);
    } else {
      pending.resolve(data.data);
    }
  }

  #sendCommand(cmd, args) {
    const schema = CommandSchemas[cmd];
    if (schema) {
      const result = schema.safeParse(args);
      if (!result.success) {
        return Promise.reject(new ConsoleSDKError({
          code: SDKErrorCode.INVALID_SCHEMA,
          message: `[ConsoleSDK] Invalid args for ${cmd}`,
          cause: result.error.issues,
        }));
      }
    }

    const nonce = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) => (i === 6 ? (b & 0x0f) | 0x40 : i === 8 ? (b & 0x3f) | 0x80 : b).toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    // Fixed undefined timeout variable
    const timeoutMs = CommandTimeout[cmd] ?? 8000; 

    // Moved sending the message below the promise creation so it doesn't resolve before listener exists
    const promise = new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.#pendingCommands.delete(nonce);
        reject(new ConsoleSDKError({
          code: SDKErrorCode.SHELL_TIMEOUT,
          message: `[ConsoleSDK] Command ${cmd} timed out after ${timeoutMs}ms`,
        }));
      }, timeoutMs);

      this.#pendingCommands.set(nonce, { resolve, reject, timeoutId });
    });

    this.#postToShell([Opcode.FRAME, { cmd, args, nonce, frameId: this.frameId }]);
    
    return promise;
  }

  #postToShell(message) {
    if (!this.source) {
      console.warn("[ConsoleSDK] No shell source to post to");
      return;
    }
    // Fixed to send to the parent shell, not the iframe's own window
    this.source.postMessage(message, this.sourceOrigin);
  }

  #once(eventName, listener) {
    const unsub = this.on(eventName, (data) => {
      unsub();
      listener(data);
    });
  }

  #dispatchEvent(eventName, rawData) { // Renamed from #dispatchEvents for consistency
    if (eventName === PlatformEvent.READY) {
      const ReadySchema = EventSchemas[PlatformEvent.READY];
      if (ReadySchema) {
        const result = ReadySchema.safeParse(rawData);
        if (!result.success) {
          console.error("[ConsoleSDK] Invalid READY payload:", result.error.issues);
          return;
        }
        this.isReady = true;
        this.#readyData = result.data;
        rawData = result.data; // Update rawData so the rest of the function passes validated data
      } else {
        this.isReady = true;
        this.#readyData = rawData;
      }
    }

    // Fixed block-scoping bug and incorrect schema target
    const schema = EventSchemas[eventName]; 
    if (schema && eventName !== PlatformEvent.READY) { // Don't parse READY twice
      const result = schema.safeParse(rawData);
      if (!result.success) {
        console.warn(`[ConsoleSDK] Invalid event payload for ${eventName}:`, result.error.issues);
        return;
      }
      rawData = result.data; 
    }

    const listeners = this.#eventListeners.get(eventName);
    if (listeners) {
      for (const fn of listeners) {
        try { fn(rawData); } catch (err) {
          console.error(`[ConsoleSDK] Listener error for ${eventName}:`, err);
        }
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // COMMANDS
  // ------------------------------------------------------------------------------------------

  getUser() {
    return this.#sendCommand(Command.GET_USER, {});
  }

  getEnergyStatus() {
    return this.#sendCommand(Command.ENERGY_STATUS, {});
  }

  joinLobby() {
    return this.#sendCommand(Command.JOIN_LOBBY, {});
  }

  leaveLobby() {
    return this.#sendCommand(Command.LEAVE_LOBBY, {});
  }

  getLobbyState() {
    return this.#sendCommand(Command.GET_LOBBY_STATE, {});
  }

  startMatchmaking(criteria) {
    return this.#sendCommand(Command.START_MATCHMAKING, { criteria });
  }

  cancelMatchmaking() {
    return this.#sendCommand(Command.CANCEL_MATCHMAKING, {});
  }

  createRoom({ isPrivate = false, maxPlayers = 8, settings } = {}) {
    return this.#sendCommand(Command.CREATE_ROOM, { isPrivate, maxPlayers, settings });
  }

  joinRoom(roomCode) {
    if (!roomCode) throw new Error("joinRoom: roomCode is required");
    return this.#sendCommand(Command.JOIN_ROOM, { roomCode });
  }

  leaveRoom() {
    return this.#sendCommand(Command.LEAVE_ROOM, {});
  }

  getRoomState() {
    return this.#sendCommand(Command.GET_ROOM_STATE, {});
  }

  kickPlayer(targetUserId, reason) {
    if (!targetUserId) throw new Error("kickPlayer: targetUserId is required");
    return this.#sendCommand(Command.KICK_PLAYER, { targetUserId, reason });
  }

  startMatch(config) {
    return this.#sendCommand(Command.START_MATCH, { config });
  }

  joinMatch(matchId) {
    if (!matchId) throw new Error("joinMatch: matchId is required");
    return this.#sendCommand(Command.JOIN_MATCH, { matchId });
  }

  leaveMatch() {
    return this.#sendCommand(Command.LEAVE_MATCH, {});
  }

  getMatch() {
    return this.#sendCommand(Command.GET_MATCH, {});
  }

  /**
   * Send a game action.
   *
   * @param {string} actionId   - identifies the action type (e.g. "MOVE_PIECE")
   * @param {unknown} payload   - game-specific data; keep under 10 KB
   * @param {number} sequence   - monotonically increasing per-client counter
   */
  sendAction(actionId, payload, sequence) {
    return this.#sendCommand(Command.SEND_ACTION, { actionId, payload, sequence });
  }

  showAdBreak(adType = "interstitial") {
    return this.#sendCommand(Command.SHOW_AD_BREAK, { adType });
  }

  closeAd() {
    return this.#sendCommand(Command.CLOSE_AD, {});
  }

  purchaseItem(itemId, idempotencyKey) {
    if (!itemId) throw new Error("purchaseItem: itemId is required");
    return this.#sendCommand(Command.PURCHASE_ITEM, { itemId, idempotencyKey });
  }

  /** Invite a friend into the room you're in. */
  sendInvite(friendUserId) {
    if (!friendUserId) throw new Error("sendInvite: friendUserId is required");
    return this.#sendCommand(Command.SEND_INVITE, { friendUserId });
  }

  // ── Singleplayer ───────────────────────────────────────────

  /** Call when a run starts. Resolves to { sessionId, startedAt }. */
  startSession() {
    return this.#sendCommand(Command.START_SESSION, {});
  }

  /**
   * Call when the run ends. Pass `score` to put it on the leaderboard.
   * Resolves to { sessionId, durationMs, score: { storedScore, improved, ... } | null }.
   */
  endSession({ completed = true, score, metadata } = {}) {
    return this.#sendCommand(Command.END_SESSION, { completed, score, metadata });
  }
}
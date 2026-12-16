// SDK for async (turn-by-turn) games, hosted by apps/shell-async.
//
// Same transport as @parthgoyal123/console-sdk: [opcode, data] tuples over postMessage,
// commands matched to replies by nonce. The difference is the command set:
// an async game loads a match, submits a move against a known version, and
// hears about opponents' moves through GAME_STATE_UPDATE events.

import {
  AsyncCommandSchemas,
  AsyncResponseSchemas,
  AsyncEventSchemas,
  AsyncCommand,
  AsyncEvent,
  Opcode,
  SDK_VERSION,
  SDKErrorCode,
} from "@parthgoyal123/console-sdk-shared";
import { ConsoleSDKError } from "@parthgoyal123/console-sdk";

const DEFAULT_TIMEOUT_MS = 10000;

export class AsyncConsoleSDK {
  frameId = null;
  clientId = null;
  source = null;
  sourceOrigin = "*";
  isReady = false;

  #pending = new Map();
  #listeners = new Map();
  #readyData = null;
  #boundHandleMessage = this.#handleMessage.bind(this);

  /** @param {string} clientId the game id */
  constructor(clientId) {
    this.clientId = clientId;
    if (typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    this.frameId = params.get("frameId");
    if (!this.frameId) {
      console.warn("[AsyncConsoleSDK] No frameId in the URL; was this page opened by shell-async?");
    }

    this.source = window.parent !== window ? window.parent : window.opener;
    this.sourceOrigin = document.referrer ? new URL(document.referrer).origin : "*";

    window.addEventListener("message", this.#boundHandleMessage);
    this.#handshake();
  }

  // ── Events ─────────────────────────────────────────────────

  on(eventName, listener) {
    if (!this.#listeners.has(eventName)) this.#listeners.set(eventName, new Set());
    this.#listeners.get(eventName).add(listener);
    return () => this.#listeners.get(eventName)?.delete(listener);
  }

  off(eventName, listener) {
    this.#listeners.get(eventName)?.delete(listener);
  }

  /** Resolves with { player, serverTime, sdkVersion } once the shell accepts the handshake. */
  ready() {
    if (this.isReady) return Promise.resolve(this.#readyData);
    return new Promise((resolve) => {
      const unsub = this.on(AsyncEvent.READY, (data) => {
        unsub();
        resolve(data);
      });
    });
  }

  close(reason = "SDK closed") {
    if (typeof window !== "undefined") {
      window.removeEventListener("message", this.#boundHandleMessage);
    }
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timeoutId);
      pending.reject(new ConsoleSDKError({ code: SDKErrorCode.SOCKET_DISCONNECTED, message: reason }));
    }
    this.#pending.clear();
    this.#listeners.clear();
    this.isReady = false;
  }

  // ── Commands ───────────────────────────────────────────────

  /** → { games: AsyncGameSummary[] } — the player's active matches for this game. */
  loadActiveGames() {
    return this.#send(AsyncCommand.LOAD_ACTIVE_GAMES, {});
  }

  /** → AsyncGameState. Also makes this the match the shell watches for updates. */
  loadGameState(matchId) {
    return this.#send(AsyncCommand.LOAD_GAME_STATE, { matchId });
  }

  /**
   * → AsyncGameState for the new match. The game's server plugin builds the initial state
   * (from `settings`, optional) and decides who moves first (usually the creator).
   */
  createGame(opponentIds, settings) {
    return this.#send(AsyncCommand.CREATE_GAME, { opponentIds, ...(settings ? { settings } : {}) });
  }

  /**
   * Submit a move made against `expectedVersion`. Rejects with code
   * STALE_STATE if an opponent moved first — reload and try again — NOT_YOUR_TURN, or
   * INVALID_MOVE (the game's server rules refused it; the message says why).
   * The game-server computes the new state: → AsyncGameState after the move
   */
  submitMove(matchId, move, expectedVersion) {
    return this.#send(AsyncCommand.SUBMIT_MOVE, { matchId, move, expectedVersion });
  }

  /** → AsyncGameState after resigning */
  resign(matchId) {
    return this.#send(AsyncCommand.RESIGN, { matchId });
  }

  // ── Internals ──────────────────────────────────────────────

  #handshake() {
    const payload = { v: 1, frameId: this.frameId, clientId: this.clientId, sdkVersion: SDK_VERSION };
    const result = AsyncCommandSchemas.HANDSHAKE.safeParse(payload);
    if (!result.success) {
      console.error("[AsyncConsoleSDK] Handshake validation failed:", result.error.issues);
      return;
    }
    this.source?.postMessage([Opcode.HANDSHAKE, result.data], this.sourceOrigin);
  }

  #handleMessage(event) {
    if (this.sourceOrigin !== "*" && event.origin !== this.sourceOrigin) return;
    if (event.source !== this.source) return;

    const tuple = event.data;
    if (!Array.isArray(tuple) || tuple.length !== 2) return;
    const [opcode, data] = tuple;

    if (opcode === Opcode.FRAME) this.#handleFrame(data);
    else if (opcode === Opcode.CLOSE) this.close(data?.reason ?? "Shell closed connection");
  }

  #handleFrame(data) {
    if (!data || typeof data !== "object") return;

    if (data.evt) {
      this.#dispatch(data.evt, data.data);
      return;
    }

    const pending = this.#pending.get(data.nonce);
    if (!pending) return;
    clearTimeout(pending.timeoutId);
    this.#pending.delete(data.nonce);

    if (data.error) {
      pending.reject(new ConsoleSDKError({
        code: data.error.code ?? SDKErrorCode.SERVER_ERROR,
        message: data.error.message ?? "Unknown shell error",
        cause: data.error,
      }));
      return;
    }

    const schema = AsyncResponseSchemas[data.cmd];
    const result = schema ? schema.safeParse(data.data) : { success: true, data: data.data };
    if (!result.success) {
      pending.reject(new ConsoleSDKError({
        code: SDKErrorCode.INVALID_SCHEMA,
        message: `[AsyncConsoleSDK] Invalid response for ${data.cmd}`,
        cause: result.error.issues,
      }));
      return;
    }
    pending.resolve(result.data);
  }

  #dispatch(eventName, rawData) {
    const schema = AsyncEventSchemas[eventName];
    let payload = rawData;
    if (schema) {
      const result = schema.safeParse(rawData);
      if (!result.success) {
        console.warn(`[AsyncConsoleSDK] Invalid payload for ${eventName}:`, result.error.issues);
        return;
      }
      payload = result.data;
    }

    if (eventName === AsyncEvent.READY) {
      this.isReady = true;
      this.#readyData = payload;
    }

    for (const fn of this.#listeners.get(eventName) ?? []) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[AsyncConsoleSDK] Listener error for ${eventName}:`, err);
      }
    }
  }

  #send(cmd, args) {
    const schema = AsyncCommandSchemas[cmd];
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      return Promise.reject(new ConsoleSDKError({
        code: SDKErrorCode.INVALID_SCHEMA,
        message: `[AsyncConsoleSDK] Invalid args for ${cmd}`,
        cause: parsed.error.issues,
      }));
    }
    if (!this.source) {
      return Promise.reject(new ConsoleSDKError({
        code: SDKErrorCode.NOT_READY,
        message: "[AsyncConsoleSDK] No shell to talk to",
      }));
    }

    const nonce = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) => (i === 6 ? (b & 0x0f) | 0x40 : i === 8 ? (b & 0x3f) | 0x80 : b).toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
    const promise = new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        this.#pending.delete(nonce);
        reject(new ConsoleSDKError({
          code: SDKErrorCode.SHELL_TIMEOUT,
          message: `[AsyncConsoleSDK] ${cmd} timed out after ${DEFAULT_TIMEOUT_MS}ms`,
        }));
      }, DEFAULT_TIMEOUT_MS);
      this.#pending.set(nonce, { resolve, reject, timeoutId });
    });

    this.source.postMessage(
      [Opcode.FRAME, { cmd, args: parsed.data, nonce, frameId: this.frameId }],
      this.sourceOrigin,
    );
    return promise;
  }
}

// Unified Game Client SDK supporting direct WebSocket mode (`ws`) and embedded iframe mode (`iframe`).
// Browser-safe (zero Node built-ins) and Node-compatible (global WebSocket or passed `{ WebSocket }`).

import { IframeClient } from "./IframeClient.js";

function makeUuid() {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return [...bytes]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

function detectIframeRuntime() {
  if (typeof window === "undefined") return false;
  if (window.parent === window && !window.opener) return false;
  const params = new URLSearchParams(window.location.search);
  return Boolean(params.get("frameId") ?? params.get("frame_id"));
}

export class GameClient {
  #listeners = new Map();
  #pendingActions = new Map();
  #pendingMatchStart = null;
  #pendingMatchState = null;
  #ws = null;
  #wsCtor = null;
  #wsOrigin = null;
  #reassumptionToken = null;
  #closedByUser = false;
  #reconnectTimer = null;
  #readyPromise = null;
  #actionSequence = 0;
  #lastStateSequence = -1;
  #iframe = null;

  constructor({
    gameId = null,
    clientId = null,
    wsAuthUrl = null,
    mode = "auto",
    WebSocket: CustomWebSocket = null,
    autoReconnect = true,
    reconnectDelayMs = 250,
    actionTimeoutMs = 10_000,
    autoConnect = Boolean(wsAuthUrl),
  } = {}) {
    this.gameId = gameId ?? clientId;
    this.wsAuthUrl = wsAuthUrl;
    this.autoReconnect = autoReconnect;
    this.reconnectDelayMs = reconnectDelayMs;
    this.actionTimeoutMs = actionTimeoutMs;
    this.#wsCtor = CustomWebSocket ?? globalThis.WebSocket;

    const chosenMode = mode === "auto"
      ? (wsAuthUrl ? "ws" : detectIframeRuntime() ? "iframe" : "ws")
      : mode;

    if (!["ws", "iframe"].includes(chosenMode)) {
      throw new Error(`Unsupported GameClient mode "${chosenMode}". Expected "auto", "ws", or "iframe".`);
    }
    this.mode = chosenMode;
    this.isReady = false;
    this.room = null;
    this.reassumptionToken = null;

    if (this.mode === "iframe") {
      this.#iframe = new IframeClient(this.gameId ?? "");
      return;
    }

    if (autoConnect && wsAuthUrl) {
      this.connect(wsAuthUrl).catch(() => {});
    }
  }

  on(eventName, fn) {
    if (this.#iframe) return this.#iframe.on(eventName, fn);
    if (!this.#listeners.has(eventName)) this.#listeners.set(eventName, new Set());
    this.#listeners.get(eventName).add(fn);
    return () => this.#listeners.get(eventName)?.delete(fn);
  }

  off(eventName, fn) {
    if (this.#iframe) return this.#iframe.off(eventName, fn);
    this.#listeners.get(eventName)?.delete(fn);
  }

  #emit(eventName, data) {
    for (const fn of this.#listeners.get(eventName) ?? []) fn(data);
  }

  async connect(wsAuthUrl = this.wsAuthUrl) {
    if (this.#iframe) return this.#iframe.ready();
    if (!wsAuthUrl) throw new Error("wsAuthUrl is required to connect over WebSocket");
    if (!this.#wsCtor) throw new Error("No WebSocket implementation found (pass `{ WebSocket }` on older Node)");

    this.wsAuthUrl = wsAuthUrl;
    this.#wsOrigin = new URL(wsAuthUrl).origin;
    this.#closedByUser = false;
    this.#openSocket(wsAuthUrl);
    return this.ready();
  }

  ready() {
    if (this.#iframe) return this.#iframe.ready();
    if (this.isReady) {
      return Promise.resolve({ mode: "ws", room: this.room, reassumptionToken: this.#reassumptionToken });
    }
    if (!this.#readyPromise) {
      this.#readyPromise = new Promise((resolve, reject) => {
        const offReady = this.on("HANDSHAKE_COMPLETE", (data) => {
          cleanup();
          resolve({ mode: "ws", room: this.room, reassumptionToken: data?.reassumptionToken ?? this.#reassumptionToken });
        });
        const offErr = this.on("ERROR", (err) => {
          if (this.isReady) return;
          cleanup();
          reject(Object.assign(new Error(err?.message ?? err?.code ?? "WebSocket handshake failed"), err));
        });
        const offClose = this.on("DISCONNECTED", (ev) => {
          if (this.isReady) return;
          cleanup();
          reject(new Error(`WebSocket closed before handshake (${ev?.code ?? "closed"} ${ev?.reason ?? ""})`.trim()));
        });
        function cleanup() {
          offReady();
          offErr();
          offClose();
        }
      });
    }
    return this.#readyPromise;
  }

  #openSocket(url) {
    if (this.#ws && this.#ws.readyState < 2) {
      try { this.#ws.close(1000, "Replacing connection"); } catch {}
    }

    const ws = new this.#wsCtor(url);
    this.#ws = ws;

    const onMessage = async (event) => {
      const raw = typeof event.data === "string"
        ? event.data
        : event.data instanceof ArrayBuffer || ArrayBuffer.isView(event.data)
          ? new TextDecoder().decode(event.data)
          : typeof event.data?.text === "function"
            ? await event.data.text()
            : String(event.data ?? "");

      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      this.#handleServerMessage(msg);
    };

    const onClose = (event) => {
      const code = event?.code ?? 1006;
      const reason = event?.reason ?? "";
      this.#emit("DISCONNECTED", { code, reason });

      // Codes 4001-4004 are intentional terminal closes (replaced, kicked, left, room closed).
      const terminal = code >= 4001 && code <= 4004;
      if (!this.#closedByUser && !terminal && this.autoReconnect && this.#reassumptionToken && this.#wsOrigin) {
        this.#emit("RECONNECTING", { code, reason });
        clearTimeout(this.#reconnectTimer);
        this.#reconnectTimer = setTimeout(() => {
          if (this.#closedByUser) return;
          this.#openSocket(`${this.#wsOrigin}/ws?resume=${encodeURIComponent(this.#reassumptionToken)}`);
        }, this.reconnectDelayMs);
        this.#reconnectTimer.unref?.();
      } else {
        this.#rejectAllPending(new Error(`WebSocket closed (${code} ${reason})`.trim()));
      }
    };

    const onError = (err) => {
      this.#emit("ERROR", { code: "E_WS_SOCKET", message: err?.message ?? "WebSocket error" });
    };

    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("message", onMessage);
      ws.addEventListener("close", onClose);
      ws.addEventListener("error", onError);
    } else if (typeof ws.on === "function") {
      ws.on("message", (data) => onMessage({ data }));
      ws.on("close", (code, reason) => onClose({ code, reason: reason?.toString?.() ?? "" }));
      ws.on("error", onError);
    }
  }

  #handleServerMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { type, data } = msg;

    if (type === "HANDSHAKE_COMPLETE") {
      const wasReconnect = this.isReady;
      this.isReady = true;
      this.#reassumptionToken = data?.reassumptionToken ?? this.#reassumptionToken;
      this.reassumptionToken = this.#reassumptionToken;
      if (wasReconnect) this.#emit("RECONNECTED", data);
      else this.#emit("CONNECTED", data);
      this.#emit("HANDSHAKE_COMPLETE", data);
      return;
    }

    if (type === "ROOM_JOINED" || type === "ROOM_STATE_UPDATE" || type === "ROOM_PLAYER_JOINED" || type === "ROOM_PLAYER_LEFT") {
      if (data?.room) this.room = data.room;
      this.#emit(type, data);
      return;
    }

    if (type === "MATCH_JOINED") {
      this.#actionSequence = 0;
      this.#lastStateSequence = -1;
      if (this.#pendingMatchStart) {
        const p = this.#pendingMatchStart;
        this.#pendingMatchStart = null;
        clearTimeout(p.timer);
        p.resolve(data);
      }
      this.#emit("MATCH_JOINED", data);
      return;
    }

    if (type === "MATCH_STATE_UPDATE") {
      const seq = Number(data?.sequence ?? 0);
      if (!data?.snapshot && seq < this.#lastStateSequence) return;
      this.#lastStateSequence = seq;
      if (this.#pendingMatchState) {
        const p = this.#pendingMatchState;
        this.#pendingMatchState = null;
        clearTimeout(p.timer);
        p.resolve(data);
      }
      this.#emit("MATCH_STATE_UPDATE", data);
      return;
    }

    if (type === "ACTION_RESULT") {
      const pending = this.#pendingActions.get(data?.sequence) ??
        [...this.#pendingActions.values()].find((item) => item.actionId === data?.actionId);
      if (pending) {
        this.#pendingActions.delete(pending.sequence);
        clearTimeout(pending.timer);
        if (data?.accepted) {
          pending.resolve(data);
        } else {
          pending.reject(
            Object.assign(new Error(data?.reason ?? data?.errorCode ?? "Action rejected"), {
              code: data?.errorCode,
              errorCode: data?.errorCode,
              reason: data?.reason,
              sequence: data?.sequence,
              actionId: data?.actionId,
            }),
          );
        }
      }
      this.#emit("ACTION_RESULT", data);
      return;
    }

    if (type === "ERROR") {
      if (this.#pendingMatchStart) {
        const p = this.#pendingMatchStart;
        this.#pendingMatchStart = null;
        clearTimeout(p.timer);
        p.reject(Object.assign(new Error(data?.message ?? data?.code ?? "Match start failed"), data));
      }
      this.#emit("ERROR", data);
      return;
    }

    this.#emit(type, data);
  }

  #sendFrame(type, data = {}, sequence = 0) {
    if (!this.#ws || this.#ws.readyState !== 1) {
      throw new Error("WebSocket is not open");
    }
    this.#ws.send(JSON.stringify({ type, data, sequence, timestamp: Date.now() }));
  }

  #rejectAllPending(err) {
    if (this.#pendingMatchStart) {
      clearTimeout(this.#pendingMatchStart.timer);
      this.#pendingMatchStart.reject(err);
      this.#pendingMatchStart = null;
    }
    if (this.#pendingMatchState) {
      clearTimeout(this.#pendingMatchState.timer);
      this.#pendingMatchState.reject(err);
      this.#pendingMatchState = null;
    }
    for (const [seq, item] of this.#pendingActions) {
      clearTimeout(item.timer);
      item.reject(err);
      this.#pendingActions.delete(seq);
    }
  }

  createRoom(opts = {}) {
    if (this.#iframe) return this.#iframe.createRoom(opts);
    throw new Error("createRoom() in ws mode should call your API server (or use IframeClient / @game-portal/dev-kit/client)");
  }

  joinRoom(roomCode) {
    if (this.#iframe) return this.#iframe.joinRoom(roomCode);
    throw new Error("joinRoom() in ws mode should call your API server and pass wsAuthUrl to connect()");
  }

  getRoomState() {
    if (this.#iframe) return this.#iframe.getRoomState();
    return Promise.resolve(this.room);
  }

  async startMatch(config = {}) {
    if (this.#iframe) return this.#iframe.startMatch(config);
    await this.ready();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingMatchStart = null;
        reject(new Error("START_MATCH timed out"));
      }, this.actionTimeoutMs);
      this.#pendingMatchStart = { resolve, reject, timer };
      this.#sendFrame("START_MATCH", config, 0);
    });
  }

  async sendAction(actionIdOrPayload, maybePayload, explicitSequence = null) {
    if (this.#iframe) {
      if (typeof actionIdOrPayload === "object" && actionIdOrPayload !== null && maybePayload === undefined) {
        return this.#iframe.sendAction(makeUuid(), actionIdOrPayload, ++this.#actionSequence);
      }
      return this.#iframe.sendAction(actionIdOrPayload, maybePayload, explicitSequence ?? ++this.#actionSequence);
    }

    await this.ready();
    let actionId;
    let payload;
    if (typeof actionIdOrPayload === "object" && actionIdOrPayload !== null && maybePayload === undefined) {
      actionId = makeUuid();
      payload = actionIdOrPayload;
    } else {
      actionId = String(actionIdOrPayload || makeUuid());
      payload = maybePayload ?? {};
    }

    const sequence = explicitSequence ?? ++this.#actionSequence;
    if (sequence > this.#actionSequence) this.#actionSequence = sequence;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingActions.delete(sequence);
        reject(new Error(`Action sequence ${sequence} (${actionId}) timed out`));
      }, this.actionTimeoutMs);
      this.#pendingActions.set(sequence, { actionId, sequence, resolve, reject, timer });
      this.#sendFrame("SEND_ACTION", { actionId, sequence, payload }, sequence);
    });
  }

  async getMatch() {
    if (this.#iframe) return this.#iframe.getMatch();
    await this.ready();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingMatchState = null;
        reject(new Error("GET_MATCH timed out"));
      }, this.actionTimeoutMs);
      this.#pendingMatchState = { resolve, reject, timer };
      this.#sendFrame("GET_MATCH", {}, 0);
    });
  }

  async leaveRoom() {
    if (this.#iframe) return this.#iframe.leaveRoom();
    this.#closedByUser = true;
    clearTimeout(this.#reconnectTimer);
    if (this.#ws && this.#ws.readyState === 1) {
      this.#sendFrame("LEAVE_ROOM", {}, 0);
    }
    this.close();
  }

  simulateDisconnect() {
    if (this.#iframe) throw new Error("simulateDisconnect is for ws mode");
    if (this.#ws && this.#ws.readyState <= 1) {
      if (typeof this.#ws.terminate === "function") this.#ws.terminate();
      else this.#ws.close(3000, "Simulated network drop");
    }
  }

  close(reason = "Client closed") {
    if (this.#iframe) return this.#iframe.close(reason);
    this.#closedByUser = true;
    clearTimeout(this.#reconnectTimer);
    this.#rejectAllPending(new Error(reason));
    if (this.#ws && this.#ws.readyState < 2) {
      try {
        this.#ws.close(1000, reason);
      } catch {}
    }
  }
}

export function createGameClient(options = {}) {
  return new GameClient(options);
}

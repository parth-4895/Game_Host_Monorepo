// Browser-safe zero-dependency postMessage client for games running inside
// Dev-Kit (`--panes`) or the Game Portal shell iframe.

const Opcode = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2 };
const SDK_VERSION = "1.0.0";

function makeNonce() {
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

export class IframeClient {
  #pending = new Map();
  #listeners = new Map();
  #readyData = null;
  #onMessage = null;

  constructor(clientId) {
    this.mode = "iframe";
    this.clientId = clientId ?? "";
    this.isReady = false;

    if (typeof window === "undefined") {
      this.frameId = "";
      this.roomCode = null;
      this.launchToken = null;
      return;
    }

    const params = new URLSearchParams(window.location.search);
    this.frameId = params.get("frameId") ?? params.get("frame_id") ?? "";
    this.roomCode = params.get("roomCode") ?? params.get("room_code");
    this.launchToken = params.get("token");
    this.source = window.parent !== window ? window.parent : window.opener;
    this.sourceOrigin = typeof document !== "undefined" && document.referrer ? new URL(document.referrer).origin : "*";

    this.#onMessage = (event) => {
      if (this.sourceOrigin !== "*" && event.origin !== this.sourceOrigin) return;
      if (event.source !== this.source) return;
      const tuple = event.data;
      if (!Array.isArray(tuple) || tuple.length < 2) return;
      const [opcode, data] = tuple;
      if (opcode === Opcode.FRAME) this.#handleFrame(data);
      if (opcode === Opcode.CLOSE) this.#emit("DISCONNECTED", { reason: data?.reason ?? "closed" });
    };

    window.addEventListener("message", this.#onMessage);
    this.handshake();
  }

  handshake() {
    this.source?.postMessage(
      [
        Opcode.HANDSHAKE,
        {
          v: 1,
          frameId: this.frameId,
          clientId: this.clientId,
          roomCode: this.roomCode,
          sdkVersion: SDK_VERSION,
          ...(this.launchToken ? { token: this.launchToken } : {}),
        },
      ],
      this.sourceOrigin,
    );
  }

  on(eventName, fn) {
    if (!this.#listeners.has(eventName)) this.#listeners.set(eventName, new Set());
    this.#listeners.get(eventName).add(fn);
    return () => this.#listeners.get(eventName)?.delete(fn);
  }

  off(eventName, fn) {
    this.#listeners.get(eventName)?.delete(fn);
  }

  ready() {
    if (this.isReady) return Promise.resolve(this.#readyData);
    return new Promise((resolve) => {
      const off = this.on("READY", (data) => {
        off();
        resolve(data);
      });
    });
  }

  send(cmd, args = {}, timeoutMs = 10_000) {
    const nonce = makeNonce();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(nonce);
        reject(new Error(`Shell command ${cmd} timed out`));
      }, timeoutMs);
      this.#pending.set(nonce, { resolve, reject, timer });
      this.source?.postMessage([Opcode.FRAME, { cmd, args, nonce, frameId: this.frameId }], this.sourceOrigin);
    });
  }

  createRoom(opts = {}) { return this.send("CREATE_ROOM", opts); }
  joinRoom(roomCode) { return this.send("JOIN_ROOM", { roomCode }); }
  getRoomState() { return this.send("GET_ROOM_STATE", {}); }
  leaveRoom() { return this.send("LEAVE_ROOM", {}); }
  startMatch(config) { return this.send("START_MATCH", { config }); }
  sendAction(actionId, payload, sequence) { return this.send("SEND_ACTION", { actionId, payload, sequence }); }
  getMatch() { return this.send("GET_MATCH", {}); }
  close(reason = "Client closed") {
    if (typeof window !== "undefined" && this.#onMessage) {
      window.removeEventListener("message", this.#onMessage);
    }
    this.source?.postMessage([Opcode.CLOSE, { reason }], this.sourceOrigin);
  }

  #handleFrame(data) {
    if (!data || typeof data !== "object") return;
    if (data.evt) {
      if (data.evt === "READY") {
        this.isReady = true;
        this.#readyData = data.data;
      }
      this.#emit(data.evt, data.data);
      return;
    }
    const item = this.#pending.get(data.nonce);
    if (!item) return;
    clearTimeout(item.timer);
    this.#pending.delete(data.nonce);
    if (data.error) {
      item.reject(Object.assign(new Error(data.error.message ?? data.error.code ?? "Shell error"), data.error));
    } else {
      item.resolve(data.data);
    }
  }

  #emit(eventName, payload) {
    for (const fn of this.#listeners.get(eventName) ?? []) fn(payload);
  }
}

export const ConsoleSDK = IframeClient;

export function createIframeClient(clientId) {
  return new IframeClient(clientId);
}

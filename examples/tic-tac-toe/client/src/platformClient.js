// Lightweight zero-dependency wrapper for the ConsoleSDK postMessage frame protocol.
// Sends commands to the Dev-Kit / platform shell, which talks to the game-server over WebSocket.

const Opcode = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2 };
const SDK_VERSION = "1.0.0";

function makeNonce() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b, i) => (i === 6 ? (b & 0x0f) | 0x40 : i === 8 ? (b & 0x3f) | 0x80 : b).toString(16).padStart(2, "0"))
    .join("")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

export class PlatformFrameClient {
  #pending = new Map();
  #listeners = new Map();
  #readyData = null;

  constructor(clientId) {
    this.clientId = clientId;
    this.isReady = false;
    const params = new URLSearchParams(window.location.search);
    this.frameId = params.get("frameId") ?? params.get("frame_id") ?? "";
    this.roomCode = params.get("roomCode") ?? params.get("room_code");
    this.launchToken = params.get("token");
    this.source = window.parent !== window ? window.parent : window.opener;
    this.sourceOrigin = document.referrer ? new URL(document.referrer).origin : "*";

    window.addEventListener("message", (event) => {
      if (this.sourceOrigin !== "*" && event.origin !== this.sourceOrigin) return;
      if (event.source !== this.source) return;
      const tuple = event.data;
      if (!Array.isArray(tuple) || tuple.length < 2) return;
      const [opcode, data] = tuple;
      if (opcode === Opcode.FRAME) this.#onFrame(data);
      if (opcode === Opcode.CLOSE) this.#dispatch("DISCONNECTED", { reason: data?.reason ?? "closed" });
    });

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

  ready() {
    if (this.isReady) return Promise.resolve(this.#readyData);
    return new Promise((resolve) => {
      const off = this.on("READY", (data) => {
        off();
        resolve(data);
      });
    });
  }

  #send(cmd, args = {}) {
    const nonce = makeNonce();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(nonce);
        reject(new Error(`Shell command ${cmd} timed out`));
      }, 10000);
      this.#pending.set(nonce, { resolve, reject, timer });
      this.source?.postMessage([Opcode.FRAME, { cmd, args, nonce, frameId: this.frameId }], this.sourceOrigin);
    });
  }

  #onFrame(data) {
    if (!data || typeof data !== "object") return;
    if (data.evt) {
      if (data.evt === "READY") {
        this.isReady = true;
        this.#readyData = data.data;
      }
      this.#dispatch(data.evt, data.data);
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

  #dispatch(eventName, payload) {
    for (const fn of this.#listeners.get(eventName) ?? []) fn(payload);
  }

  createRoom(opts = {}) { return this.#send("CREATE_ROOM", opts); }
  joinRoom(roomCode) { return this.#send("JOIN_ROOM", { roomCode }); }
  getRoomState() { return this.#send("GET_ROOM_STATE", {}); }
  leaveRoom() { return this.#send("LEAVE_ROOM", {}); }
  startMatch(config) { return this.#send("START_MATCH", { config }); }
  sendAction(actionId, payload, sequence) { return this.#send("SEND_ACTION", { actionId, payload, sequence }); }
}

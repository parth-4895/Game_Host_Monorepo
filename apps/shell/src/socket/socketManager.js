import { RtcTransport } from "./rtcTransport.js";

//constants
const connectionStateConstants = {
  OPEN: "open",
  IDLE: "idle",
  CONNECTING: "connecting",
  DISCONNECTED: "disconnected",
  RECONNECTING: "reconnecting",
};

// the game-server closed the socket on purpose: reconnecting would be wrong
//   4001 replaced (the same user connected somewhere else: reconnecting would kick that one,
//        which reconnects and kicks this one, forever), 4002 left, 4003 kicked, 4004 room closed
const FinalCloseCodes = {
  4001: "replaced",
  4002: "left",
  4003: "kicked",
  4004: "room_closed",
};

const DefaulMaxReconnectAttempt = 5;
const DefaultBaseBackoffMs = 1000;
const DefaulMaxBackoffMs = 30000;

class SocketManager {
  constructor({
    wsUrl,
    onMessage,
    onStateChange,
    maxReconnectAttempts = DefaulMaxReconnectAttempt,
    baseBackoffMs = DefaultBaseBackoffMs,
    maxBackoffMs = DefaulMaxBackoffMs,
    // webrtc DataChannel next to the websocket (./rtcTransport.js); the game-server's
    // packages/config/transport.json decides, in websocket mode the offer is simply refused
    webrtc = true,
    rtcOptions = {},
  }) {
    if (wsUrl == null || wsUrl == "") {
      throw Error(
        "[socketManager]: connection can't be esatblished without the wsUrl",
      );
    }
    if (typeof onMessage !== "function") {
      throw Error("[sockeManager]: onMessage should be an callback function");
    }

    this.wsUrl = wsUrl;
    this.onMessage = onMessage;
    this.onStateChange = onStateChange;
    this.baseBackoffMs = baseBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.ws = null;
    this.connectionState = connectionStateConstants.IDLE;
    this.maxReconnectAttempts = maxReconnectAttempts;
    this.reconnectionAttempt = 0;
    this.sendQueue = [];
    this.intentionalClose = false;
    this.pendingHandshakePayload = null;
    this._reconnectTimeoutId = null;
    this.handshakeComplete = false; // HANDSHAKE_COMPLETE on the current socket (webrtc may start)
    this.rtc = webrtc
      ? new RtcTransport({ ...rtcOptions, sendWs: (msg) => this.#sendOverWs(msg), onMessage: (msg) => this.onMessage(msg, "rtc") })
      : null;
    this.#watchVisibility();
  }
  //fucntions
  connect(handShakePayload) {
    if (
      this.connectionState == connectionStateConstants.OPEN ||
      this.connectionState == connectionStateConstants.CONNECTING
    ) {
      return;
    }
    this.pendingHandshakePayload = handShakePayload;
    this.intentionalClose = false;
    this.#_setConnectionstate(connectionStateConstants.CONNECTING);
    this.#openSocket();
  }
  disconnect() {
    this.intentionalClose = true;
    if (this._reconnectTimeoutId !== null) {
      clearTimeout(this._reconnectTimeoutId);
      this._reconnectTimeoutId = null;
    }
    if (this.ws) {
      this.ws.close();
    }
    this.ws = null;
    this.rtc?.close();
    this.sendQueue = [];
    this.reconnectionAttempt = 0;
    this.#_setConnectionstate(connectionStateConstants.IDLE);
  }
  // the player's transport choice, any time (also mid-match): true = add the webrtc channel
  // (the server's transport mode must allow it), false = websocket only
  setWebrtc(on) {
    if (!this.rtc) return;
    if (!on) {
      this.rtc.disable();
      return;
    }
    this.rtc.enable();
    if (this.handshakeComplete) this.rtc.start();
  }

  // sends a command envelope { type, sequence, timestamp, data }, queued while the socket is not open
  // SEND_ACTION uses the webrtc channel when it is up
  send(message) {
    if (this.rtc?.trySendAction(message)) {
      return;
    }
    this.#sendOverWs(message);
  }
  //internal functions

  #sendOverWs(message) {
    if (this.ws && this.connectionState == connectionStateConstants.OPEN) {
      this.#_rawSend(message);
    } else {
      this.sendQueue.push(message);
    }
  }

  // mobile: tell the game-server when the page goes to the background (it starts the soft ghost
  // at once instead of after a missed heartbeat) and when it is back; renegotiate the webrtc
  // channel, which dies in the background. Only on an open socket, never queued.
  #watchVisibility() {
    if (typeof document === "undefined") return;
    document.addEventListener("visibilitychange", () => {
      if (this.connectionState != connectionStateConstants.OPEN || !this.handshakeComplete) return;
      const visible = document.visibilityState === "visible";
      this.#_rawSend({ type: visible ? "CLIENT_RESUMED" : "CLIENT_SUSPENDED", sequence: 0, timestamp: Date.now(), data: {} });
      if (visible) this.rtc?.resume();
    });
  }

  //defines the opensocket
  #openSocket() {
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;
    // Ignore events from a socket we've already replaced: a late onclose from
    // the old one must not null out or "reconnect" the new one.
    ws.onopen = () => ws === this.ws && this.#onOpen();
    ws.onmessage = (event) => ws === this.ws && this.#onMessage(event);
    ws.onclose = (event) => ws === this.ws && this.#onClose(event);
    ws.onerror = (event) => ws === this.ws && this.#onError(event);
  }
  //start the websocket connection
  #onOpen() {
    this.reconnectionAttempt = 0;
    this.#_setConnectionstate(connectionStateConstants.OPEN);
    if (this.pendingHandshakePayload) {
      this.#_rawSend(this.pendingHandshakePayload);
    }
    this.#_drainQueue();
  }
  //handles the incoming input
  #onMessage(event) {
    //not validating the json format here
    let parsed;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      console.error("[socketManager]: failed to parse the incoming messsage");
      return;
    }
    // webrtc signaling, stale state updates and swallowed duplicate results stop here
    if (this.rtc?.handleWsMessage(parsed)) {
      return;
    }
    // second argument: the transport it arrived on ("ws" | "rtc")
    this.onMessage(parsed, "ws");
    if (parsed?.type === "HANDSHAKE_COMPLETE") {
      this.handshakeComplete = true;
      this.rtc?.start();
    }
  }
  //handle the errors from the ws
  #onError(error) {
    console.error("[socket manager]: websocket error", error);
  }

  #onClose(event) {
    this.ws = null;
    this.handshakeComplete = false;
    // actions the channel had not settled go out again on the next socket (the server drops duplicates)
    const pending = this.rtc?.close() ?? [];
    this.sendQueue.unshift(...pending);
    if (this.intentionalClose) {
      this.#_setConnectionstate(connectionStateConstants.IDLE);
      this.intentionalClose = false;
      return;
    }
    const finalReason = FinalCloseCodes[event?.code];
    if (finalReason) {
      this.sendQueue = [];
      this.#_setConnectionstate(connectionStateConstants.DISCONNECTED);
      this.onMessage({
        __internal: true,
        type: "DISCONNECTED",
        data: { canReconnect: false, reason: finalReason, code: event.code },
      });
      return;
    }
    this.#_setConnectionstate(connectionStateConstants.RECONNECTING);
    this.#scheduleRestart();
  }

  #scheduleRestart() {
    this.reconnectionAttempt += 1;
    if (this.reconnectionAttempt > this.maxReconnectAttempts) {
      this.#_setConnectionstate(connectionStateConstants.DISCONNECTED);
      this.#_sendDiscconectedMessage();
      return;
    }
    this.#_sendReconnectingMessage();
    const delay = Math.min(
      this.baseBackoffMs * 2 ** (this.reconnectionAttempt - 1),
      this.maxBackoffMs,
    );
    this._reconnectTimeoutId = this.#_setTimout(delay);
  }

  //helperfunctions
  #_setConnectionstate(newstate) {
    this.connectionState = String(newstate);
    if (this.onStateChange) {
      this.onStateChange(newstate);
    }
  }

  #_rawSend(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  #_drainQueue() {
    while (this.sendQueue.length > 0) {
      const msg = this.sendQueue.shift();
      this.ws.send(JSON.stringify(msg));
    }
  }

  #_sendDiscconectedMessage() {
    this.onMessage({
      __internal: true,
      type: "DISCONNECTED",
      // Shape matches EventSchemas.DISCONNECTED so the SDK accepts it.
      data: {
        code: 1006,
        reason: `Gave up after ${this.maxReconnectAttempts} reconnect attempts`,
        canReconnect: false,
      },
    });
  }

  #_sendReconnectingMessage() {
    this.onMessage({
      __internal: true,
      type: "RECONNECTING",
      data: {
        attempt: this.reconnectionAttempt,
        maxAttempts: this.maxReconnectAttempts,
      },
    });
  }

  #_setTimout(delay) {
    return setTimeout(() => {
      this._reconnectTimeoutId = null;
      this.#openSocket();
    }, delay);
  }
}

export { SocketManager, connectionStateConstants };

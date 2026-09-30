//constants
const connectionStateConstants = {
  OPEN: "open",
  IDLE: "idle",
  CONNECTING: "connecting",
  DISCONNECTED: "disconnected",
  RECONNECTING: "reconnecting",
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
    this.sendQueue = [];
    this.reconnectionAttempt = 0;
    this.#_setConnectionstate(connectionStateConstants.IDLE);
  }
  // Send now if the socket is open, otherwise queue until it (re)opens.
  send(msg) {
    if (this.connectionState === connectionStateConstants.OPEN && this.ws) {
      this.#_rawSend(msg);
    } else {
      this.sendQueue.push(msg);
    }
  }
  //internal functions

  //defines the opensocket
  #openSocket() {
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;
    // Ignore events from a socket we've already replaced: a late onclose from
    // the old one must not null out or "reconnect" the new one.
    ws.onopen = () => ws === this.ws && this.#onOpen();
    ws.onmessage = (event) => ws === this.ws && this.#onMessage(event);
    ws.onclose = () => ws === this.ws && this.#onClose();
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
    this.onMessage(parsed);
  }
  //handle the errors from the ws
  #onError(error) {
    console.error("[socket manager]: websocket error", error);
  }

  #onClose() {
    this.ws = null;
    if (this.intentionalClose) {
      this.#_setConnectionstate(connectionStateConstants.IDLE);
      this.intentionalClose = false;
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

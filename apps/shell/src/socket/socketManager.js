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
    baseBackoffMs = baseBackoffMs,
    maxBackoffMs = maxBackoffMs,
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
    this.baseBackoffMs = DefaultBaseBackoffMs;
    this.maxBackoffMs = DefaulMaxBackoffMs;
    this.ws = null;
    this.connectionState = connectionStateConstants.IDLE;
    this.maxReconnectAttempts = DefaulMaxReconnectAttempt;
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

  send(msg) {
    if (this.connectionState === connectionStateConstants.OPEN) {
      this.#_rawSend(msg);
    } else {
      this.sendQueue.push(msg);
    }
  }

  //internal functions

  //defines the opensocket
  #openSocket() {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.onopen = () => this.#onOpen();
    this.ws.onmessage = (event) => this.#onMessage(event);
    this.ws.onclose = (event) => this.#onClose(event);
    this.ws.onerror = (event) => this.#onError(event);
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
    } catch (error) {
      console.error("[socketManager]: failed to parse the incoming messsage");
    }
    this.onMessage(parsed);
  }
  //handle the errors from the ws
  #onError(error) {
    console.error("[socket manager]: websocket error", error);
  }

  #onClose(event) {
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
      data: { canReconnect: false },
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

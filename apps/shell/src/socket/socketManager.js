//constants
const connectionStateConstants = {
  OPEN: "open",
  IDLE: "idle",
  CONNECTING: "connecting",
  DISCONNECTED: "disconnecting",
  RECONNECTING: "reconnecting",
};
class SocketManager {
  constructor({ wsUrl, onMessage, onStateChange }) {
    if (wsUrl == null || wsUrl == "") {
      throw Error(
        "[socketManager]: connection can't be esatblished without the wsUrl",
      );
    }
    if (typeof onmessage !== "function") {
      throw Error("[sockeManager]: onMessage should be an callback function");
    }

    this.wsUrl = wsUrl;
    this.onMessage = onMessage;
    this.onStateChange = onStateChange;
    this.ws = null;
    this.connectionState = connectionStateConstants.IDLE;
    this.reconnectionAttempt = 0;
    this.sendqueue = [];
    this.intentionalClose = false;
    this.pendingHandshakePayload = null;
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
  //internal functions

  //defines the opensocket
  #openSocket() {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.onopen = () => this.#onOpen();
  }
  //start the websocket connection
  #onOpen() {
    this.reconnectionAttempt = 0;
    this.#_setConnectionstate(connectionStateConstants.OPEN);
    if (this.pendingHandshakePayload) {
      this.#_rawSend(this.pendingHandshakePayload);
    }

  }

  //helperfunctions
  #_setConnectionstate(currentState) {
    this.connectionState = String(currentState);
  }

  #_rawSend(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  #_drainqueue(){}

}

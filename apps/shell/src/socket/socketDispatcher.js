import { postToFrame } from "../utils/postToFrame";
import { Opcode } from "@console/sdk-Shared";

const ShellScopedEvents = new Set([
  "LOBBY_JOINED",
  "LOBBY_STATE_UPDATE",
  "ROOM_CREATED",
  "ROOM_JOINED",
  "ROOM_STATE_UPDATE",
  "ROOM_PLAYER_JOINED",
  "ROOM_PLAYER_LEFT",
  "ROOM_PLAYER_KICKED",
  "ROOM_CLOSED",
  "ROOM_READY_STATE_UPDATE",
  "MATCHMAKING_FAILED",
  "PLAYER_CONNECTION_LOST",
  "PLAYER_CONNECTION_RESTORED",
]);

const InternalMessageTypes = new Set(["RECONNECTING", "DISCONNECTED"]);

class socketDispatcher {
  constructor({ sessionStore, onShellEvent }) {
    if (typeof onShellEvent !== "function") {
      throw new Error("[socketdispatcher]: onshellevnet should be an function"); // we are throwing error we have to see where we are handling them
    }
    if (!sessionStore) {
      throw new Error();
    }
    this.sessionStore = sessionStore;
    this.onShellEvent = onShellEvent;
  }

  dipatch(message) {
    if (!message || typeof message !== "object") {
      console.error("[socketDispatcher]: recived non object  messages ");
      return;
    }
    if (message.__internal == true) {
      this.#handleInternalMessages(message);
      return;
    }
    const { type } = message;
    if (!type) {
      console.error(
        "[socketdispatcher]: recived message does not have defined typ,dropping",
        message,
      );
      return;
    }
    if (type == "MATCH_JOINED") {
      this.#handleMatchJoined(message);
      return;
    }

    if (this.#isShellScopedEvent(type)) {
      this.#relayToShell(message);
      return;
    }
    this.#relayToIframe(message); // all other events are redirected to frame add other events if needed
  }

  #handleInternalMessages(message) {
    const { data, type } = message;
    if (!InternalMessageTypes.has(type)) {
      console.error("[socketDispatcher]: invalid internal message ");
      return;
    }
    this.onShellEvent({ type: type, data: data });
    this.#relayToIframe({ type: type, data: data }); // for custom reconnect and disconnect
  }

  #handleMatchJoined(message) {
    const { data } = message;
    if (data?.roomCode) {
      this.sessionStore.updatePhaseByMatchId(data.roomCode, "in_match");
    }
    this.onShellEvent("MATCH_JOINED", data);
    this.#relayToIframe(message);
  }

  #relayToShell(message) {
    this.onShellEvent(message.type, message.data);
  }
  #relayToIframe(message) {
    // just an assumption of the edge case that maybe there can two  session exist(not possible )
    const { type, data } = message;
    let sessions;
    if (data?.roomCode) {
      sessions = this.sessionStore.getByRoomCode(data.roomCode);
    } else {
      sessions = this.sessionStore.getAll();
    }

    const payload = { type, data };
    for (const session of sessions) {
      if (session.iframeWindow) {
        postToFrame(session.iframeWindow, payload);
      }
    }
  }
  #isShellScopedEvent(type) {
    return SHELL_SCOPED_EVENTS.has(type);
  }

}

export {socketDispatcher}
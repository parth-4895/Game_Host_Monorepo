import { AppError, Errors } from "@game-portal/errors";
import WebSocket from "ws";
import { getLogger } from "@game-portal/observability";

const log = getLogger("rtc");

// outgoing side of the webrtc transport, used by MessageDispatcher:
// a message of a type in webrtc.fastMessages goes over the player's open DataChannel,
// everything else (or when the channel is missing / congested / failing) goes over the websocket
//
// reliable tail: the channel drops packets, and a lost *latest* state update is never
// replaced when nothing newer follows (turn games: the board freezes). so when no newer
// message of the same type follows within webrtc.reliableTailMs, the last one is sent again
// over the websocket. tick games always send something newer first, so it never fires for
// them; clients drop the copy when they already have that sequence. 0 turns it off
export class FastPath {
  constructor({ transportConfig, stats }) {
    this.config = transportConfig;
    this.stats = stats;
  }

  // -> true when sent over the DataChannel, false = caller sends it over the websocket
  trySend(ws, type, message) {
    const cfg = this.config.getWebrtc();
    if (!cfg.fastMessages.includes(type)) return false;
    // whatever way this one goes, a pending tail of this type is older now
    this.#cancelTail(ws, type);
    const session = ws.rtc;
    if (!session?.open || !session.dc) return false;

    const fallback = (reason) => {
      session.stats.fallbackOut++;
      this.stats.fallbackOut++;
      log.fail(new AppError(Errors.RTC_SEND_FAILED, { userId: ws.userId, type, reason }), "fast send skipped", {}, "debug");
      return false;
    };

    if (message.length > cfg.maxFastMessageBytes) {
      return fallback(`message ${message.length} bytes > maxFastMessageBytes ${cfg.maxFastMessageBytes}`);
    }
    try {
      if (!session.dc.isOpen()) return fallback("channel not open");
      if (session.dc.bufferedAmount() > cfg.maxBufferedBytes) return fallback("channel congested");
      // the return value only says sent-now vs buffered, both are delivered
      session.dc.sendMessage(message);
    } catch (err) {
      return fallback(String(err?.message ?? err));
    }
    session.stats.fastOut++;
    this.stats.fastOut++;
    log.trace({ userId: ws.userId, type, bytes: message.length }, "fast out");
    this.#armTail(ws, type, message, cfg.reliableTailMs);
    return true;
  }

  #armTail(ws, type, message, ms) {
    if (!(ms > 0)) return;
    ws.fastTails ??= new Map();
    const timer = setTimeout(() => {
      ws.fastTails.delete(type);
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(message);
      this.stats.tailOut++;
      log.trace({ userId: ws.userId, type }, "reliable tail out");
    }, ms);
    timer.unref?.();
    ws.fastTails.set(type, timer);
  }

  #cancelTail(ws, type) {
    const timer = ws.fastTails?.get(type);
    if (timer) {
      clearTimeout(timer);
      ws.fastTails.delete(type);
    }
  }
}

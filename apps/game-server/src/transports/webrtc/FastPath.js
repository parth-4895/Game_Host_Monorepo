import { AppError, Errors } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";

const log = getLogger("rtc");

// outgoing side of the webrtc transport, used by MessageDispatcher:
// a message of a type in webrtc.fastMessages goes over the player's open DataChannel,
// everything else (or when the channel is missing / congested / failing) goes over the websocket
export class FastPath {
  constructor({ transportConfig, stats }) {
    this.config = transportConfig;
    this.stats = stats;
  }

  // -> true when sent over the DataChannel, false = caller sends it over the websocket
  trySend(ws, type, message) {
    const session = ws.rtc;
    if (!session?.open || !session.dc) return false;
    const cfg = this.config.getWebrtc();
    if (!cfg.fastMessages.includes(type)) return false;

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
    return true;
  }
}

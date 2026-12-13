import WebSocket from "ws";
import { AppError, Errors, toAppError } from "@game-portal/errors";
import { getLogger } from "@game-portal/observability";
import { RTC_COMMANDS } from "./rtcCommands.js";

const log = getLogger("rtc");

// the native library is only loaded when the first offer arrives in webrtc mode,
// so websocket-only setups never need it
let libPromise = null;
function loadLib() {
  libPromise ??= import("node-datachannel")
    .then((mod) => mod.default ?? mod)
    .catch((err) => {
      libPromise = null;
      throw new AppError(Errors.RTC_LIB_MISSING, {}, err);
    });
  return libPromise;
}

// one WebRTC peer per player socket (ws.rtc), the game-server is the answering side:
//   client RTC_OFFER (with its "fast" DataChannel) -> server answers + trickles ICE
//   -> DataChannel open -> RTC_READY -> fast data uses the channel (FastPath)
// anything going wrong (timeout, failed ICE, channel closed) -> RTC_FALLBACK, websocket only
//
// incoming channel messages go through the normal HandleMessage pipeline (same size /
// allowlist / zod / phase checks, same per-socket ordering as the websocket)
export class RtcManager {
  #sessions = new Set();
  #lib = null;

  constructor({ transportConfig, stats }) {
    this.config = transportConfig;
    this.stats = stats;
    this.messageHandler = null;
  }

  setMessageHandler(messageHandler) {
    this.messageHandler = messageHandler;
  }

  // extra websocket commands for HandleMessage (signaling)
  commands() {
    const withHandler = (name, handler) => ({ ...RTC_COMMANDS[name], handler, invalidError: Errors.RTC_SIGNAL_INVALID });
    return {
      RTC_OFFER: withHandler("RTC_OFFER", (ws, data) => this.#offer(ws, data)),
      RTC_ICE_CANDIDATE: withHandler("RTC_ICE_CANDIDATE", (ws, data) => this.#candidate(ws, data)),
      RTC_CLOSE: withHandler("RTC_CLOSE", (ws) => this.close(ws, "client asked")),
    };
  }

  async #offer(ws, { sdp }) {
    const ctx = { userId: ws.userId, roomId: ws.roomId };
    if (this.config.getMode() !== "webrtc") {
      throw new AppError(Errors.RTC_DISABLED, { ...ctx, mode: this.config.getMode() });
    }
    const lib = (this.#lib ??= await loadLib());
    this.close(ws, "new offer"); // one peer per socket

    const cfg = this.config.getWebrtc();
    const pc = new lib.PeerConnection(`player-${ws.userId}`, {
      iceServers: cfg.iceServers,
      portRangeBegin: cfg.portRangeBegin,
      portRangeEnd: cfg.portRangeEnd,
    });
    const session = {
      pc,
      dc: null,
      open: false,
      closed: false,
      startedAt: Date.now(),
      openedAt: null,
      timer: null,
      stats: { fastOut: 0, fastIn: 0, fallbackOut: 0 },
    };
    ws.rtc = session;
    this.#sessions.add(session);
    this.stats.offers++;
    log.debug(ctx, "offer received, answering");

    pc.onLocalDescription((localSdp, type) => {
      if (!session.closed) this.#signal(ws, "RTC_ANSWER", { sdp: localSdp, type });
    });
    pc.onLocalCandidate((candidate, mid) => {
      if (!session.closed) this.#signal(ws, "RTC_ICE_CANDIDATE", { candidate, mid });
    });
    pc.onStateChange((state) => {
      log.debug({ ...ctx, state }, "peer state");
      if (state === "failed" || state === "disconnected") {
        this.#fallback(ws, session, Errors.RTC_CONNECTION_FAILED, { state });
      }
    });
    pc.onDataChannel((dc) => this.#attachChannel(ws, session, dc));

    session.timer = setTimeout(() => {
      if (!session.open) this.#fallback(ws, session, Errors.RTC_CONNECT_TIMEOUT, { ms: cfg.connectTimeoutMs });
    }, cfg.connectTimeoutMs);

    try {
      pc.setRemoteDescription(sdp, "offer");
    } catch (err) {
      this.#fallback(ws, session, Errors.RTC_NEGOTIATION_FAILED, { what: "offer", reason: String(err?.message ?? err) });
      throw new AppError(Errors.RTC_NEGOTIATION_FAILED, ctx, err);
    }
  }

  #candidate(ws, { candidate, mid }) {
    const session = ws.rtc;
    if (!session || session.closed) {
      throw new AppError(Errors.RTC_NO_OFFER, { userId: ws.userId });
    }
    try {
      session.pc.addRemoteCandidate(candidate, mid);
    } catch (err) {
      // one bad candidate is not fatal, ICE may still succeed with the others
      log.fail(new AppError(Errors.RTC_NEGOTIATION_FAILED, { userId: ws.userId, what: "candidate" }, err), "candidate rejected", {}, "debug");
    }
  }

  #attachChannel(ws, session, dc) {
    if (ws.rtc !== session || session.closed) {
      dc.close();
      return;
    }
    session.dc = dc;
    const onOpen = () => {
      if (session.open || session.closed) return;
      session.open = true;
      session.openedAt = Date.now();
      clearTimeout(session.timer);
      this.stats.opened++;
      log.info(
        { userId: ws.userId, roomId: ws.roomId, label: dc.getLabel(), setupMs: session.openedAt - session.startedAt },
        "fast channel open",
      );
      this.#signal(ws, "RTC_READY", { label: dc.getLabel() });
    };
    dc.onOpen(onOpen);
    if (dc.isOpen()) onOpen();
    dc.onMessage((msg) => this.#inbound(ws, session, msg));
    dc.onClosed(() => this.#fallback(ws, session, Errors.RTC_CHANNEL_CLOSED, { by: "channel closed" }));
    dc.onError((err) => this.#fallback(ws, session, Errors.RTC_CHANNEL_CLOSED, { by: "channel error", reason: String(err) }));
  }

  #inbound(ws, session, msg) {
    if (session.closed) return;
    const text = typeof msg === "string" ? msg : msg.toString();
    let type;
    try {
      type = JSON.parse(text)?.type;
    } catch {
      // invalid json is answered by HandleMessage like on the websocket
    }
    if (type !== undefined && !this.config.getWebrtc().inboundMessages.includes(type)) {
      const error = new AppError(Errors.RTC_INBOUND_NOT_ALLOWED, { userId: ws.userId, type });
      log.fail(error, "message dropped", {}, "debug");
      this.#signal(ws, "ERROR", error.toClient());
      return;
    }
    session.stats.fastIn++;
    this.stats.fastIn++;
    log.trace({ userId: ws.userId, type, bytes: text.length }, "fast in");
    this.messageHandler.handleMsg(ws, Buffer.from(text), "rtc");
  }

  // the channel is gone for some reason: back to websocket only, the client is told
  #fallback(ws, session, error, details = {}) {
    if (session.closed) return;
    session.closed = true;
    const level = error.code === Errors.RTC_CHANNEL_CLOSED.code ? "info" : "warn";
    log.fail(new AppError(error, { userId: ws.userId, roomId: ws.roomId, ...details }), "fast channel down, using the websocket", {}, level);
    this.#teardown(session);
    this.stats.fallbacks++;
    if (ws.rtc === session) {
      ws.rtc = null;
      this.#signal(ws, "RTC_FALLBACK", { code: error.code });
    }
  }

  // socket closed / new offer / client asked: no RTC_FALLBACK message
  close(ws, reason) {
    const session = ws.rtc;
    if (!session) return;
    ws.rtc = null;
    if (session.closed) return;
    session.closed = true;
    this.#teardown(session);
    log.debug({ userId: ws.userId, reason, ...session.stats }, "fast channel closed");
  }

  #teardown(session) {
    clearTimeout(session.timer);
    session.open = false;
    this.#sessions.delete(session);
    try {
      session.dc?.close();
    } catch {
      // already closed
    }
    try {
      session.pc.close();
    } catch {
      // already closed
    }
  }

  #signal(ws, type, data) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, data }));
    }
  }

  // /health
  getStats() {
    return {
      mode: this.config.getMode(),
      libLoaded: Boolean(this.#lib),
      activePeers: this.#sessions.size,
      openChannels: [...this.#sessions].filter((s) => s.open).length,
      ...this.stats,
    };
  }

  async shutdown() {
    for (const session of [...this.#sessions]) {
      session.closed = true;
      this.#teardown(session);
    }
    try {
      this.#lib?.cleanup?.();
    } catch (err) {
      log.fail(toAppError(err), "webrtc library cleanup failed", {}, "warn");
    }
  }
}

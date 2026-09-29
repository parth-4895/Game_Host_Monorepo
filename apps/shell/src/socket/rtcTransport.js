// client side of the game-server's webrtc transport (server: apps/game-server/src/transports/)
//
// the websocket stays the main connection: handshake, commands, room events and the
// signaling below. this adds an unordered, no-retransmit DataChannel ("fast") next to it:
//   server -> client  MATCH_STATE_UPDATE   (webrtc.fastMessages)
//   client -> server  SEND_ACTION          (webrtc.inboundMessages)
// the server decides: in websocket mode it answers the offer with ERROR E8001 and this
// stays off for the socket. whatever goes wrong, everything keeps working over the websocket.
//
// signaling (over the websocket):
//   client -> server  RTC_OFFER {sdp, type}, RTC_ICE_CANDIDATE {candidate, mid}, RTC_CLOSE {}
//   server -> client  RTC_ANSWER, RTC_ICE_CANDIDATE, RTC_READY {label}, RTC_FALLBACK {code}, ERROR {code: E8xxx}
//
// because the channel drops and reorders packets:
// - actions: only one SEND_ACTION is in flight over the channel at a time. the worker drops
//   any sequence <= the last one it applied (E3005), so a later action overtaking an earlier
//   one would make the earlier one get lost for good. the in-flight action is resent every
//   resendMs until its ACTION_RESULT (always over the websocket) arrives; the E3005 answer
//   to such a resend is swallowed
// - state: a MATCH_STATE_UPDATE older than the last one applied is dropped (both transports),
//   a snapshot: true update always replaces. updates of a match whose MATCH_JOINED (websocket)
//   has not arrived yet are held back until it does, so the game never sees state first

const DefaultIceServers = [{ urls: "stun:stun.l.google.com:19302" }];
const ChannelLabel = "fast";
const DefaultResendMs = 150;
const DefaultMaxResends = 5; // then the action goes over the websocket once
const DefaultConnectTimeoutMs = 10000; // the server gives up after 5s and sends RTC_FALLBACK
const DefaultRetryDelaysMs = [1000, 5000, 15000]; // renegotiation after a fallback, per socket
const DefaultMaxBufferedBytes = 65536;
const DefaultJoinHoldMs = 1000;
const SettledMemory = 64;

// the server has no webrtc for this socket: do not offer again until the next socket
const DisablingCodes = new Set(["E8001", "E8002"]);
// the offer itself failed: count as a failed attempt
const FailedOfferCodes = new Set(["E8003", "E8004"]);
const DuplicateActionCode = "E3005";

const rtcStateConstants = {
  OFF: "off", // not started / closed
  NEGOTIATING: "negotiating",
  READY: "ready", // fast data over the channel
  WAITING_RETRY: "waiting-retry",
  DISABLED: "disabled", // server in websocket mode (or no webrtc in this browser)
};

class RtcTransport {
  constructor({
    sendWs,
    onMessage,
    onStateChange,
    iceServers = DefaultIceServers, // browser format: [{ urls, username?, credential? }]
    rtcConfig = {}, // extra RTCConfiguration, eg. { iceTransportPolicy: "relay" } to force TURN
    PeerConnection = globalThis.RTCPeerConnection,
    resendMs = DefaultResendMs,
    maxResends = DefaultMaxResends,
    connectTimeoutMs = DefaultConnectTimeoutMs,
    retryDelaysMs = DefaultRetryDelaysMs,
    maxBufferedBytes = DefaultMaxBufferedBytes,
    joinHoldMs = DefaultJoinHoldMs,
    enabled = true, // false: never offer until enable() (the player chose the websocket)
  }) {
    if (typeof sendWs !== "function" || typeof onMessage !== "function") {
      throw new Error("[rtcTransport]: sendWs and onMessage should be callback functions");
    }
    this.sendWs = sendWs; // (message) => sends over the websocket (or queues it)
    this.onMessage = onMessage; // same handler as for websocket messages
    this.onStateChange = onStateChange;
    this.iceServers = iceServers;
    this.rtcConfig = rtcConfig;
    this.PeerConnection = PeerConnection;
    this.resendMs = resendMs;
    this.maxResends = maxResends;
    this.connectTimeoutMs = connectTimeoutMs;
    this.retryDelaysMs = retryDelaysMs;
    this.maxBufferedBytes = maxBufferedBytes;
    this.joinHoldMs = joinHoldMs;

    this.enabled = enabled;
    this.state = PeerConnection ? rtcStateConstants.OFF : rtcStateConstants.DISABLED;
    this.pc = null;
    this.dc = null;
    this.retryAttempt = 0;
    this._connectTimeoutId = null;
    this._retryTimeoutId = null;

    this.actionQueue = []; // SEND_ACTION envelopes waiting for the one in flight
    this.inFlight = null; // { message, sequence, resends, overChannel, timerId }
    this.settled = []; // action sequences that already got their ACTION_RESULT

    this.lastStateSeq = new Map(); // matchId -> last applied MATCH_STATE_UPDATE sequence
    this.joinedMatches = new Set(); // matchIds whose MATCH_JOINED (or a snapshot) arrived
    this.heldUpdates = new Map(); // matchId -> { messages, timerId }

    this.stats = { offers: 0, ready: 0, fallbacks: 0, fastIn: 0, fastOut: 0, resends: 0, staleDropped: 0 };
  }

  isReady() {
    return this.state === rtcStateConstants.READY && this.dc?.readyState === "open";
  }

  // call once the websocket handshake is complete (HANDSHAKE_COMPLETE)
  async start() {
    if (!this.enabled || this.state === rtcStateConstants.DISABLED) return;
    if (this.state === rtcStateConstants.NEGOTIATING || this.state === rtcStateConstants.READY) return;
    this.#clearRetry();
    this.#setState(rtcStateConstants.NEGOTIATING);
    this.stats.offers++;

    const pc = new this.PeerConnection({ ...this.rtcConfig, iceServers: this.iceServers });
    const dc = pc.createDataChannel(ChannelLabel, { ordered: false, maxRetransmits: 0 });
    this.pc = pc;
    this.dc = dc;

    pc.onicecandidate = (event) => {
      if (this.pc !== pc || !event.candidate?.candidate) return;
      this.sendWs(envelope("RTC_ICE_CANDIDATE", { candidate: event.candidate.candidate, mid: event.candidate.sdpMid ?? "0" }));
    };
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        this.#fail(`peer ${pc.connectionState}`, { notifyServer: true });
      }
    };
    dc.onmessage = (event) => {
      if (this.dc !== dc) return;
      this.#channelMessage(event.data);
    };
    dc.onclose = () => {
      if (this.dc === dc) this.#fail("channel closed", { notifyServer: true });
    };

    this._connectTimeoutId = setTimeout(() => {
      if (this.pc === pc && this.state === rtcStateConstants.NEGOTIATING) {
        this.#fail("connect timeout", { notifyServer: true });
      }
    }, this.connectTimeoutMs);

    try {
      await pc.setLocalDescription(await pc.createOffer());
      if (this.pc !== pc) return;
      this.sendWs(envelope("RTC_OFFER", { sdp: pc.localDescription.sdp, type: "offer" }));
    } catch (err) {
      console.error("[rtcTransport]: creating the offer failed", err);
      if (this.pc === pc) this.#fail("offer failed", { notifyServer: false });
    }
  }

  // every message from the websocket goes through here first
  // -> true when it was consumed (signaling / swallowed), the caller must not handle it
  handleWsMessage(message) {
    const { type, data } = message ?? {};
    switch (type) {
      case "RTC_ANSWER":
        this.#answer(data);
        return true;
      case "RTC_ICE_CANDIDATE":
        this.#remoteCandidate(data);
        return true;
      case "RTC_READY":
        this.#ready();
        return true;
      case "RTC_FALLBACK":
        this.#serverFallback(data?.code);
        return true;
      case "ERROR":
        return this.#rtcError(data?.code);
      default:
        return !this.#filterIncoming(message);
    }
  }

  // -> true when the SEND_ACTION was taken over (channel or queue), false = send it over the websocket
  trySendAction(message) {
    if (message?.type !== "SEND_ACTION" || typeof message.data?.sequence !== "number") return false;
    if (!this.inFlight && !this.isReady() && this.actionQueue.length === 0) return false;
    this.actionQueue.push(message);
    this.#pumpActions();
    return true;
  }

  // socket closed / intentional disconnect: tears the peer down (no RTC_CLOSE, the socket is gone)
  // -> SEND_ACTIONs that were not settled, in order, for the caller to resend on the next socket
  close() {
    this.#teardown();
    this.#clearRetry();
    this.retryAttempt = 0;
    // the in-flight one may have been applied already: its copy on the next socket gets E3005
    if (this.inFlight?.overChannel) this.#rememberSettled(this.inFlight.sequence);
    const pending = this.#takePendingActions();
    for (const matchId of [...this.heldUpdates.keys()]) this.#releaseHeld(matchId);
    this.#setState(this.PeerConnection ? rtcStateConstants.OFF : rtcStateConstants.DISABLED);
    return pending;
  }

  // the player switches webrtc on: the caller starts it once the websocket handshake is done
  enable() {
    this.enabled = true;
    this.retryAttempt = 0;
    // refused before (server in websocket mode)? its mode may have changed: offer again
    if (this.state === rtcStateConstants.DISABLED && this.PeerConnection) this.#setState(rtcStateConstants.OFF);
  }

  // the player switches to the websocket only: channel closed (the server is told),
  // unsettled actions go over the websocket, no renegotiation until enable()
  disable() {
    this.enabled = false;
    this.#clearRetry();
    this.retryAttempt = 0;
    if (this.pc) {
      // tell the server first, so it does not count the closing channel as a failure (fallback)
      this.sendWs(envelope("RTC_CLOSE", {}));
      this.#teardown();
    }
    this.#flushActionsToWs();
    if (this.state !== rtcStateConstants.DISABLED) this.#setState(rtcStateConstants.OFF);
  }

  // the page came back to the foreground (mobile): the channel usually died in the background
  resume() {
    if (this.state === rtcStateConstants.WAITING_RETRY || this.state === rtcStateConstants.OFF) {
      this.retryAttempt = 0;
      this.start();
    }
  }

  // --- signaling ---

  async #answer(data) {
    const pc = this.pc;
    if (!pc || this.state !== rtcStateConstants.NEGOTIATING) return;
    try {
      await pc.setRemoteDescription({ type: data.type, sdp: data.sdp });
    } catch (err) {
      console.error("[rtcTransport]: bad answer", err);
      if (this.pc === pc) this.#fail("bad answer", { notifyServer: true });
    }
  }

  async #remoteCandidate(data) {
    const pc = this.pc;
    if (!pc || !data?.candidate) return;
    try {
      await pc.addIceCandidate({ candidate: data.candidate, sdpMid: data.mid });
    } catch (err) {
      // one bad candidate is not fatal, ICE may still succeed with the others
      console.warn("[rtcTransport]: candidate rejected", err);
    }
  }

  #ready() {
    if (!this.pc || this.state !== rtcStateConstants.NEGOTIATING) return;
    clearTimeout(this._connectTimeoutId);
    this.retryAttempt = 0;
    this.stats.ready++;
    this.#setState(rtcStateConstants.READY);
    this.#pumpActions();
  }

  // the server gave up on the channel (timeout, failed ICE, channel closed)
  #serverFallback(code) {
    if (!this.pc) return;
    this.#fail(`server fallback ${code ?? ""}`.trim(), { notifyServer: false });
  }

  #rtcError(code) {
    if (typeof code !== "string" || !code.startsWith("E8")) return false;
    if (DisablingCodes.has(code)) {
      this.#teardown();
      this.#flushActionsToWs();
      this.#setState(rtcStateConstants.DISABLED);
    } else if (FailedOfferCodes.has(code) && this.pc) {
      this.#fail(`offer refused ${code}`, { notifyServer: true });
    }
    // E8009 / E8010 and the rest: nothing to do here, never shown to the game
    return true;
  }

  // our side of the channel is gone: websocket only, maybe renegotiate later
  #fail(reason, { notifyServer }) {
    if (!this.pc) return;
    console.warn(`[rtcTransport]: fast channel down (${reason}), using the websocket`);
    this.stats.fallbacks++;
    this.#teardown();
    if (notifyServer) this.sendWs(envelope("RTC_CLOSE", {}));
    this.#flushActionsToWs();
    this.#scheduleRetry();
  }

  #scheduleRetry() {
    if (!this.enabled || this.retryAttempt >= this.retryDelaysMs.length) {
      this.#setState(rtcStateConstants.OFF);
      return;
    }
    const delay = this.retryDelaysMs[this.retryAttempt];
    this.retryAttempt += 1;
    this.#setState(rtcStateConstants.WAITING_RETRY);
    this._retryTimeoutId = setTimeout(() => {
      this._retryTimeoutId = null;
      this.#setState(rtcStateConstants.OFF);
      this.start();
    }, delay);
  }

  #clearRetry() {
    if (this._retryTimeoutId !== null) {
      clearTimeout(this._retryTimeoutId);
      this._retryTimeoutId = null;
    }
  }

  #teardown() {
    clearTimeout(this._connectTimeoutId);
    const { pc, dc } = this;
    this.pc = null;
    this.dc = null;
    try {
      dc?.close();
    } catch {
      // already closed
    }
    try {
      pc?.close();
    } catch {
      // already closed
    }
  }

  // --- actions ---

  #pumpActions() {
    if (this.inFlight || this.actionQueue.length === 0) return;
    const message = this.actionQueue.shift();
    const overChannel = this.#channelSend(message);
    if (!overChannel) this.sendWs(message);
    this.inFlight = { message, sequence: message.data.sequence, resends: 0, overChannel, timerId: null };
    if (overChannel) this.#armResend();
  }

  #armResend() {
    const flight = this.inFlight;
    flight.timerId = setTimeout(() => {
      if (this.inFlight !== flight) return;
      if (flight.resends < this.maxResends && this.#channelSend(flight.message)) {
        flight.resends++;
        this.stats.resends++;
        this.#armResend();
        return;
      }
      // channel keeps losing it (or is gone): the websocket delivers it, no more timers
      flight.overChannel = false;
      this.sendWs(flight.message);
    }, this.resendMs);
  }

  #channelSend(message) {
    if (!this.isReady()) return false;
    try {
      if (this.dc.bufferedAmount > this.maxBufferedBytes) return false;
      this.dc.send(JSON.stringify(message));
    } catch {
      return false;
    }
    this.stats.fastOut++;
    return true;
  }

  #rememberSettled(sequence) {
    this.settled.push(sequence);
    if (this.settled.length > SettledMemory) this.settled.shift();
  }

  #actionSettled(sequence) {
    this.#rememberSettled(sequence);
    if (this.inFlight?.sequence === sequence) {
      clearTimeout(this.inFlight.timerId);
      this.inFlight = null;
      this.#pumpActions();
    }
  }

  // channel gone / server has no webrtc: everything not settled goes over the websocket, in order
  // (the in-flight one may have arrived already: the server answers the copy with E3005, swallowed)
  #flushActionsToWs() {
    for (const message of this.#takePendingActions()) this.sendWs(message);
  }

  #takePendingActions() {
    const pending = [];
    if (this.inFlight) {
      clearTimeout(this.inFlight.timerId);
      if (this.inFlight.overChannel) pending.push(this.inFlight.message);
      this.inFlight = null;
    }
    pending.push(...this.actionQueue);
    this.actionQueue = [];
    return pending;
  }

  // --- incoming ---

  #channelMessage(raw) {
    let message;
    try {
      message = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      console.error("[rtcTransport]: failed to parse a channel message");
      return;
    }
    this.stats.fastIn++;
    if (this.#filterIncoming(message)) this.onMessage(message);
  }

  // -> true when the message should be handled, false when it is dropped / held back
  #filterIncoming(message) {
    const { type, data } = message ?? {};
    if (type === "ACTION_RESULT" && typeof data?.sequence === "number") {
      const alreadySettled = this.settled.includes(data.sequence);
      if (alreadySettled && data.accepted === false && data.errorCode === DuplicateActionCode) {
        return false; // answer to our own resend of an action that already went through
      }
      if (!alreadySettled) this.#actionSettled(data.sequence);
      return true;
    }
    if (type === "MATCH_JOINED" && data?.matchId) {
      this.lastStateSeq.delete(data.matchId);
      this.joinedMatches.add(data.matchId);
      // MATCH_JOINED is dispatched first, the held updates right after it
      queueMicrotask(() => this.#releaseHeld(data.matchId));
      return true;
    }
    if (type === "MATCH_ENDED" || type === "MATCH_LEFT") {
      const matchId = data?.matchId;
      if (matchId) {
        this.#releaseHeld(matchId);
        this.lastStateSeq.delete(matchId);
        this.joinedMatches.delete(matchId);
      }
      return true;
    }
    if (type === "MATCH_STATE_UPDATE" && data?.matchId && typeof data.sequence === "number") {
      return this.#acceptState(message);
    }
    return true;
  }

  #acceptState(message) {
    const { matchId, sequence, snapshot } = message.data;
    if (snapshot) {
      // a snapshot (rejoin / GET_MATCH) means the match is running, no MATCH_JOINED will follow
      this.joinedMatches.add(matchId);
      this.#dropHeld(matchId);
    } else if (!this.joinedMatches.has(matchId)) {
      this.#hold(matchId, message);
      return false;
    }
    const last = this.lastStateSeq.get(matchId);
    if (!snapshot && last !== undefined && sequence <= last) {
      this.stats.staleDropped++;
      return false;
    }
    this.lastStateSeq.set(matchId, sequence);
    return true;
  }

  #hold(matchId, message) {
    let held = this.heldUpdates.get(matchId);
    if (!held) {
      // safety net: never keep them longer than joinHoldMs
      held = { messages: [], timerId: setTimeout(() => this.#releaseHeld(matchId), this.joinHoldMs) };
      this.heldUpdates.set(matchId, held);
    }
    held.messages.push(message);
  }

  #releaseHeld(matchId) {
    const held = this.heldUpdates.get(matchId);
    if (!held) return;
    this.#dropHeld(matchId);
    this.joinedMatches.add(matchId);
    held.messages.sort((a, b) => a.data.sequence - b.data.sequence);
    for (const message of held.messages) {
      if (this.#acceptState(message)) this.onMessage(message);
    }
  }

  #dropHeld(matchId) {
    const held = this.heldUpdates.get(matchId);
    if (!held) return;
    clearTimeout(held.timerId);
    this.heldUpdates.delete(matchId);
  }

  #setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.onStateChange?.(state);
  }
}

function envelope(type, data) {
  return { type, sequence: 0, timestamp: Date.now(), data };
}

export { RtcTransport, rtcStateConstants };

// the transport switch (packages/config/transport.json) and the client sdk's handling of a
// lossy channel (RtcTransport), without any network
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { ROOT, imp } from "../helpers/paths.mjs";

const { TransportConfig } = await imp("apps/game-server/src/transports/transportConfig.js");
const { RtcTransport } = await imp("apps/shell/src/socket/rtcTransport.js");

const tmpFile = (content) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tc-")), "transport.json");
  if (content !== undefined) fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
};

// ---------- TransportConfig ----------
test("the repo's transport.json is valid and defaults to websocket", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, "packages/config/transport.json"), "utf8"));
  assert.equal(raw.mode, "websocket", "commit transport.json with mode websocket");
  const config = new TransportConfig(path.join(ROOT, "packages/config/transport.json"));
  assert.equal(config.getWebrtc()._help, undefined, "_help keys are stripped");
});

test("missing file -> websocket with the webrtc defaults (incl. reliableTailMs 250)", () => {
  const config = new TransportConfig(tmpFile());
  assert.equal(config.getMode(), "websocket");
  assert.equal(config.getWebrtc().reliableTailMs, 250);
  assert.deepEqual(config.getWebrtc().fastMessages, ["MATCH_STATE_UPDATE"]);
});

test("mode from the file, partial webrtc settings merge with the defaults", () => {
  const config = new TransportConfig(tmpFile({ mode: "webrtc", webrtc: { connectTimeoutMs: 1234 } }));
  assert.equal(config.getMode(), "webrtc");
  assert.equal(config.getWebrtc().connectTimeoutMs, 1234);
  assert.equal(config.getWebrtc().maxBufferedBytes, 65536);
});

test("unknown mode or broken json -> websocket", () => {
  assert.equal(new TransportConfig(tmpFile({ mode: "carrier-pigeon" })).getMode(), "websocket");
  assert.equal(new TransportConfig(tmpFile("{ broken")).getMode(), "websocket");
});

test("TRANSPORT_MODE overrides the file", () => {
  const before = process.env.TRANSPORT_MODE;
  process.env.TRANSPORT_MODE = "webrtc";
  try {
    assert.equal(new TransportConfig(tmpFile({ mode: "websocket" })).getMode(), "webrtc");
  } finally {
    if (before === undefined) delete process.env.TRANSPORT_MODE;
    else process.env.TRANSPORT_MODE = before;
  }
});

// ---------- RtcTransport (client sdk) ----------
function client(opts = {}) {
  const delivered = [];
  const sentWs = [];
  const rtc = new RtcTransport({
    PeerConnection: null, // no webrtc: only the message filtering is exercised
    sendWs: (m) => sentWs.push(m),
    onMessage: (m) => delivered.push(m),
    joinHoldMs: 100,
    ...opts,
  });
  // what SocketManager does with every websocket message
  const fromWs = (type, data) => {
    const msg = { type, data };
    if (!rtc.handleWsMessage(msg)) delivered.push(msg);
  };
  return { rtc, delivered, sentWs, fromWs };
}
const state = (sequence, extra = {}) => ({ matchId: "M", sequence, gameState: { v: sequence }, ...extra });
const seqs = (list) => list.filter((m) => m.type === "MATCH_STATE_UPDATE").map((m) => m.data.sequence);

test("sdk: without RTCPeerConnection it is disabled and never takes an action", () => {
  const { rtc } = client();
  assert.equal(rtc.state, "disabled");
  assert.equal(rtc.trySendAction({ type: "SEND_ACTION", data: { sequence: 1 } }), false);
});

test("sdk: stale state updates are dropped, snapshots always apply", async () => {
  const { delivered, fromWs } = client();
  fromWs("MATCH_JOINED", { matchId: "M" });
  for (const s of [0, 2, 1, 2, 3]) fromWs("MATCH_STATE_UPDATE", state(s));
  fromWs("MATCH_STATE_UPDATE", state(1, { snapshot: true }));
  fromWs("MATCH_STATE_UPDATE", state(2));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seqs(delivered), [0, 2, 3, 1, 2]);
});

test("sdk: updates that overtake MATCH_JOINED are held and delivered right after it", async () => {
  const { delivered, fromWs } = client();
  fromWs("MATCH_STATE_UPDATE", state(1));
  fromWs("MATCH_STATE_UPDATE", state(0));
  assert.equal(delivered.length, 0);
  fromWs("MATCH_JOINED", { matchId: "M" });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(delivered.map((m) => m.type), ["MATCH_JOINED", "MATCH_STATE_UPDATE", "MATCH_STATE_UPDATE"]);
  assert.deepEqual(seqs(delivered), [0, 1]);
});

test("sdk: held updates are released after joinHoldMs even without MATCH_JOINED", async () => {
  const { delivered, fromWs } = client();
  fromWs("MATCH_STATE_UPDATE", state(4));
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(seqs(delivered), [4]);
});

test("sdk: a rematch (MATCH_ENDED, new MATCH_JOINED) starts again at sequence 0", async () => {
  const { delivered, fromWs } = client();
  fromWs("MATCH_JOINED", { matchId: "M" });
  fromWs("MATCH_STATE_UPDATE", state(5));
  fromWs("MATCH_ENDED", { matchId: "M" });
  fromWs("MATCH_JOINED", { matchId: "M" });
  fromWs("MATCH_STATE_UPDATE", state(0));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(seqs(delivered), [5, 0]);
});

test("sdk: the E3005 answer to an already settled action is swallowed, other results pass", () => {
  const { delivered, fromWs } = client();
  fromWs("ACTION_RESULT", { sequence: 5, accepted: true });
  fromWs("ACTION_RESULT", { sequence: 5, accepted: false, errorCode: "E3005" });
  fromWs("ACTION_RESULT", { sequence: 6, accepted: false, errorCode: "E3005" }); // not ours to hide
  fromWs("ACTION_RESULT", { sequence: 7, accepted: false, errorCode: "E3007" });
  assert.deepEqual(delivered.map((m) => m.data.sequence), [5, 6, 7]);
});

test("sdk: signaling and E8xxx errors never reach the game, other errors do", () => {
  const { delivered, fromWs } = client();
  fromWs("RTC_ANSWER", { sdp: "x", type: "answer" });
  fromWs("RTC_READY", { label: "fast" });
  fromWs("RTC_FALLBACK", { code: "E8007" });
  fromWs("ERROR", { code: "E8001" });
  fromWs("ERROR", { code: "E2005" });
  assert.deepEqual(delivered, [{ type: "ERROR", data: { code: "E2005" } }]);
});

test("sdk: the player's switch - disabled never offers, enable() allows it again, disable() stays off", async () => {
  class FakePC {
    constructor() { this.localDescription = { sdp: "v=0" }; }
    createDataChannel() { return { readyState: "connecting", close() {} }; }
    async createOffer() { return {}; }
    async setLocalDescription() {}
    close() {}
  }
  const sent = [];
  const rtc = new RtcTransport({ PeerConnection: FakePC, sendWs: (m) => sent.push(m.type), onMessage() {}, enabled: false });
  await rtc.start();
  assert.deepEqual(sent, [], "no offer while switched off");
  rtc.enable();
  await rtc.start();
  assert.deepEqual(sent, ["RTC_OFFER"]);
  assert.equal(rtc.state, "negotiating");
  rtc.disable();
  assert.deepEqual(sent, ["RTC_OFFER", "RTC_CLOSE"], "the server is told");
  assert.equal(rtc.state, "off");
  await rtc.start();
  assert.equal(sent.length, 2, "stays off");
  rtc.handleWsMessage({ type: "ERROR", data: { code: "E8001" } }); // (no peer: ignored)
  rtc.enable();
  await rtc.start();
  assert.equal(sent.at(-1), "RTC_OFFER");
  rtc.handleWsMessage({ type: "ERROR", data: { code: "E8001" } }); // server in websocket mode
  assert.equal(rtc.state, "disabled");
  rtc.enable(); // the player tries again later
  assert.equal(rtc.state, "off");
  rtc.disable();
});

// ---------- SocketManager reconnect rules ----------
test("sdk: closes the server does on purpose (4001-4004) are final, a network drop reconnects", async () => {
  const { SocketManager } = await imp("apps/shell/src/socket/socketManager.js");
  const sockets = [];
  const RealWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      sockets.push(this);
      setImmediate(() => this.onopen?.());
    }
    send() {}
    close() {}
  };
  try {
    for (const [code, reason] of [[4001, "replaced"], [4002, "left"], [4003, "kicked"], [4004, "room_closed"]]) {
      sockets.length = 0;
      const messages = [];
      const sm = new SocketManager({ wsUrl: "ws://x/ws?token=t", onMessage: (m) => messages.push(m), webrtc: false, baseBackoffMs: 10 });
      sm.connect(null);
      await new Promise((r) => setImmediate(r));
      sockets[0].onclose({ code });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(sockets.length, 1, `${code}: no reconnect`);
      assert.equal(sm.connectionState, "disconnected");
      assert.deepEqual(messages.at(-1).data, { canReconnect: false, reason, code });
    }
    sockets.length = 0;
    const sm = new SocketManager({ wsUrl: "ws://x/ws?token=t", onMessage() {}, webrtc: false, baseBackoffMs: 10 });
    sm.connect(null);
    await new Promise((r) => setImmediate(r));
    sockets[0].onclose({ code: 1006 }); // network drop
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(sockets.length, 2, "a dropped connection reconnects");
    sm.disconnect();
  } finally {
    globalThis.WebSocket = RealWebSocket;
  }
});

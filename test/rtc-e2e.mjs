// headless end-to-end test of the webrtc transport (no browser needed):
// shell SocketManager + RtcTransport  <->  real game-server transport / HandleMessage / MessageDispatcher,
// using node-datachannel's RTCPeerConnection polyfill on the client side
//
//   node test/rtc-e2e.mjs            webrtc mode (negotiation, loss + resend, stale/held state,
//                                    fallback + renegotiation, reconnect, live switch)
//   node test/rtc-e2e.mjs websocket  websocket mode (offer refused, live switch to webrtc)
import fs from "fs";
import path from "path";
import os from "os";
import { fileURLToPath, pathToFileURL } from "url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const GS = `${ROOT}/apps/game-server`;
const imp = (p) => import(pathToFileURL(p).href);

const { WebSocketServer } = await imp(`${GS}/node_modules/ws/wrapper.mjs`);
const { RTCPeerConnection } = await imp(`${GS}/node_modules/node-datachannel/dist/esm/polyfill/index.mjs`);
const { createRealtimeTransport } = await imp(`${GS}/src/transports/index.js`);
const { MessageDispatcher } = await imp(`${GS}/src/socket/MessageDispatcher.js`);
const { HandleMessage } = await imp(`${GS}/src/socket/messageHandlers/HandleMessage.js`);
const { ConnectionRegistry } = await imp(`${GS}/src/session/ConnectionRegistry.js`);
const { SocketManager } = await imp(`${ROOT}/apps/shell/src/socket/socketManager.js`);

const configFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rtc-e2e-")), "transport.json");
const writeMode = (mode) =>
  fs.writeFileSync(configFile, JSON.stringify({ mode, webrtc: { iceServers: [], connectTimeoutMs: 3000 } }));
writeMode(process.argv[2] ?? "webrtc");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000, what = "condition") => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(20);
  }
  throw new Error(`timeout waiting for ${what}`);
};
let failures = 0;
const check = (ok, name, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
  if (!ok) failures++;
};

// ---------- server ----------
const registry = new ConnectionRegistry();
const transport = createRealtimeTransport({ configFile, watch: true });
const dispatcher = new MessageDispatcher(registry, transport.fastPath);
const worker = { lastSeq: -1, applied: [], version: 0, arrivals: [] };
const workerRouter = {
  async forwardAction(room, userId, data) {
    if (data.sequence <= worker.lastSeq) {
      dispatcher.sendTo(userId, "ACTION_RESULT", { roomId: room.roomId, accepted: false, sequence: data.sequence, actionId: data.actionId, errorCode: "E3005" });
      return;
    }
    worker.lastSeq = data.sequence;
    worker.applied.push(data.sequence);
    worker.version++;
    dispatcher.sendTo(userId, "ACTION_RESULT", { roomId: room.roomId, accepted: true, sequence: data.sequence, actionId: data.actionId });
    dispatcher.sendTo(userId, "MATCH_STATE_UPDATE", { matchId: "room1", sequence: worker.version, gameState: { applied: [...worker.applied] }, events: [], timestamp: Date.now() });
  },
};
const roomManager = { getRoomData: async () => ({ roomId: "room1", phase: "PLAYING", host: "u1", assignedWorkerId: "w1" }) };
const handler = new HandleMessage(roomManager, workerRouter, { startMatch() {} }, { markLeft() {}, sendSnapshot() {} }, null, transport.commands());
const sim = { dropRtcActions: 0 };
const realHandle = handler.handleMsg.bind(handler);
handler.handleMsg = (ws, raw, source = "ws") => {
  const msg = JSON.parse(raw.toString());
  if (msg.type === "SEND_ACTION") {
    if (source === "rtc" && sim.dropRtcActions > 0) {
      sim.dropRtcActions--;
      return; // "lost" on the channel
    }
    worker.arrivals.push(`${source}:${msg.data.sequence}`);
  }
  realHandle(ws, raw, source);
};
transport.setMessageHandler(handler);

const wss = new WebSocketServer({ port: 0 });
let serverWs = null;
wss.on("connection", (ws) => {
  ws.userId = "u1";
  ws.roomId = "room1";
  serverWs = ws;
  registry.registerSocketConnection("u1", ws);
  ws.on("message", (d) => handler.handleMsg(ws, d));
  ws.on("close", () => {
    transport.onSocketClosed(ws);
    registry.delSocketConnection("u1", ws);
  });
  ws.send(JSON.stringify({ type: "HANDSHAKE_COMPLETE", data: { reassumptionToken: "t" } }));
});
await new Promise((r) => wss.once("listening", r));

// ---------- client ----------
const received = [];
const rtcStates = [];
const client = new SocketManager({
  wsUrl: `ws://127.0.0.1:${wss.address().port}`,
  onMessage: (m) => received.push(m),
  rtcOptions: { PeerConnection: RTCPeerConnection, iceServers: [], retryDelaysMs: [300, 300], onStateChange: (s) => rtcStates.push(s) },
});
client.rtc.onStateChange = (s) => rtcStates.push(s);
let seq = 0;
const act = () => {
  const s = ++seq;
  client.send({ type: "SEND_ACTION", sequence: s, timestamp: Date.now(), data: { actionId: `a${s}`, sequence: s, payload: { n: s } } });
  return s;
};
const results = () => received.filter((m) => m.type === "ACTION_RESULT");
const states = () => received.filter((m) => m.type === "MATCH_STATE_UPDATE");
const leaked = () => received.filter((m) => m.type?.startsWith("RTC_") || (m.type === "ERROR" && m.data?.code?.startsWith("E8")) || m.data?.errorCode === "E3005");

client.connect(null);
await until(() => received.some((m) => m.type === "HANDSHAKE_COMPLETE"), 3000, "handshake");

if ((process.argv[2] ?? "webrtc") === "websocket") {
  await until(() => client.rtc.state === "disabled", 3000, "disabled");
  check(true, "websocket mode: offer refused (E8001) -> rtc disabled");
  for (let i = 0; i < 5; i++) act();
  await until(() => results().length === 5, 3000, "5 results");
  check(worker.arrivals.every((a) => a.startsWith("ws:")), "websocket mode: actions over the websocket", worker.arrivals.join(","));
  check(leaked().length === 0, "websocket mode: no signaling / E8xxx leaked to the game");
  // live switch to webrtc, new socket negotiates
  writeMode("webrtc");
  await wait(1500);
  serverWs.close();
  await until(() => client.rtc.state === "ready", 8000, "ready after switch + reconnect");
  check(true, "live switch websocket -> webrtc: next socket gets the channel");
} else {
  await until(() => client.rtc.state === "ready", 5000, "ready");
  check(true, "negotiation: RTC_READY", `(states ${rtcStates.join(">")})`);

  // 1. actions + state over the channel, in order
  for (let i = 0; i < 20; i++) act();
  await until(() => results().length === 20, 5000, "20 results");
  check(worker.arrivals.every((a) => a.startsWith("rtc:")), "20 actions over the channel", `(${worker.arrivals.length} arrivals)`);
  check(JSON.stringify(worker.applied) === JSON.stringify([...Array(20)].map((_, i) => i + 1)), "applied in order, none lost");
  await until(() => states().length === 20, 3000, "20 states");
  check(transport.getStats().fastOut >= 20, "state updates over the channel", `(server fastOut ${transport.getStats().fastOut})`);

  // 1b. the last state update is lost on the channel -> the reliable tail brings it over the websocket
  // (the native channel's methods are read-only: the session gets a proxy instead)
  const session = serverWs.rtc;
  const dc = session.dc;
  let dropOut = 1;
  session.dc = new Proxy(dc, {
    get: (t, k) => (k === "sendMessage" ? (m) => (dropOut-- > 0 ? true : t.sendMessage(m)) : typeof t[k] === "function" ? t[k].bind(t) : t[k]),
  });
  const tailBefore = transport.getStats().tailOut;
  const target = worker.version + 1;
  act();
  await until(() => states().at(-1)?.data.sequence === target, 2000, "tail state");
  check(transport.getStats().tailOut > tailBefore, "lost final state update arrives via the reliable tail", `(tailOut ${transport.getStats().tailOut})`);
  session.dc = dc;

  // 2. lost actions on the channel -> resend
  sim.dropRtcActions = 3;
  const before = worker.applied.length;
  const r1 = results().length;
  for (let i = 0; i < 5; i++) act();
  await until(() => results().length === r1 + 5, 5000, "5 more results");
  check(worker.applied.length === before + 5 && worker.applied.at(-1) === seq, "3 dropped channel packets: resent, all 5 applied in order", `(resends ${client.rtc.stats.resends})`);

  // 3. duplicate: resend while the result is in flight -> E3005 swallowed
  const r0 = results().length;
  const s = act();
  client.rtc.inFlight && client.rtc.dc.send(JSON.stringify(client.rtc.inFlight.message)); // force a copy
  await until(() => results().length > r0, 3000, "result");
  await wait(300);
  check(results().filter((m) => m.data.sequence === s).length === 1 && results().at(-1).data.accepted, "duplicate copy's E3005 is swallowed");

  // 4. stale / held state
  const n0 = states().length;
  dispatcher.sendTo("u1", "MATCH_STATE_UPDATE", { matchId: "room1", sequence: 3, gameState: {}, events: [], timestamp: 0 });
  await wait(200);
  check(states().length === n0, "stale MATCH_STATE_UPDATE dropped");
  dispatcher.sendTo("u1", "MATCH_STATE_UPDATE", { matchId: "room1", sequence: 1, snapshot: true, gameState: {}, events: [], timestamp: 0 });
  await wait(200);
  check(states().length === n0 + 1, "snapshot always applied");
  // a rematch in the same room: the new match's first state (channel) overtakes its MATCH_JOINED (websocket)
  dispatcher.sendTo("u1", "MATCH_ENDED", { matchId: "room1", reason: "completed" });
  await wait(100);
  const mark = received.length;
  dispatcher.sendTo("u1", "MATCH_STATE_UPDATE", { matchId: "room1", sequence: 0, gameState: { rematch: true }, events: [], timestamp: 0 }); // channel
  await wait(100);
  dispatcher.sendTo("u1", "MATCH_JOINED", { matchId: "room1", roomCode: "room1" }); // websocket
  await until(() => received.slice(mark).some((m) => m.type === "MATCH_STATE_UPDATE" && m.data.gameState.rematch), 2000, "held state");
  const i1 = received.findIndex((m, k) => k >= mark && m.type === "MATCH_JOINED");
  const i2 = received.findIndex((m, k) => k >= mark && m.type === "MATCH_STATE_UPDATE" && m.data.gameState.rematch);
  check(i1 !== -1 && i1 < i2, "state that overtook MATCH_JOINED is held until MATCH_JOINED");

  // 5. channel killed by the server -> fallback, websocket, renegotiation
  serverWs.rtc.dc.close();
  await until(() => client.rtc.state !== "ready", 3000, "fallback");
  const arrivalsBefore = worker.arrivals.length;
  act();
  await until(() => worker.arrivals.length > arrivalsBefore, 3000, "action during fallback");
  check(worker.arrivals.at(-1).startsWith("ws:"), "during fallback actions go over the websocket");
  await until(() => client.rtc.state === "ready", 5000, "renegotiated");
  check(true, "renegotiated after fallback");
  act();
  await until(() => worker.arrivals.at(-1) === `rtc:${seq}`, 3000, "channel again");
  check(true, "actions back on the channel");

  // 6. socket dies with an action unsettled -> resent on the next socket
  sim.dropRtcActions = 100;
  const lost = act();
  await wait(50);
  serverWs.terminate();
  await until(() => client.rtc.state === "ready", 8000, "ready after reconnect");
  sim.dropRtcActions = 0;
  await until(() => worker.applied.includes(lost), 3000, "pending action after reconnect");
  check(true, "unsettled action resent on the reconnected socket", worker.arrivals.slice(-2).join(","));

  // 7. switch server to websocket at runtime: open channel keeps working, next socket refused
  writeMode("websocket");
  await wait(1500);
  act();
  await until(() => worker.arrivals.at(-1) === `rtc:${seq}`, 3000, "open channel after switch");
  check(true, "live switch to websocket: open channel keeps running");
  serverWs.close();
  await until(() => client.rtc.state === "disabled", 8000, "disabled on next socket");
  check(true, "live switch to websocket: next socket stays on the websocket");

  await wait(200);
  check(leaked().length === 0, "no signaling / E8xxx / E3005 leaked to the game", JSON.stringify(leaked().slice(0, 3)));
  console.log("client stats", client.rtc.stats, "\nserver stats", transport.getStats());
}

client.disconnect();
await transport.shutdown();
wss.close();
console.log(failures ? `${failures} FAILED` : "ALL PASSED");
process.exit(failures ? 1 : 0);

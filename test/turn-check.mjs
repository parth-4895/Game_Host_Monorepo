// checks a STUN/TURN setup (docs/SETUP.md 15) with a real browser: headless Chrome loads the
// shell sdk and connects to the real game-server transport RELAY ONLY (iceTransportPolicy
// "relay"), so the channel can only open through the TURN server. then actions and state go
// over it both ways. (node-datachannel cannot be the client here: it does not enforce relay-only.)
//
//   TURN_URL=turn:127.0.0.1:3478?transport=udp TURN_SECRET=dev-turn-secret node test/turn-check.mjs
//   (or TURN_USERNAME + TURN_PASSWORD for static credentials; CHROME=<path> if not google-chrome)
import { spawn } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { ROOT, imp } from "./helpers/paths.mjs";

const TURN_URL = process.env.TURN_URL ?? "turn:127.0.0.1:3478?transport=udp";
const { TURN_SECRET, TURN_USERNAME, TURN_PASSWORD } = process.env;
if (!TURN_SECRET && !TURN_USERNAME) {
  console.error("set TURN_SECRET (coturn static-auth-secret) or TURN_USERNAME + TURN_PASSWORD");
  process.exit(2);
}
let username = TURN_USERNAME;
let credential = TURN_PASSWORD;
if (TURN_SECRET) {
  username = `${Math.floor(Date.now() / 1000) + 600}:turn-check`;
  credential = crypto.createHmac("sha1", TURN_SECRET).update(username).digest("base64");
}

const { WebSocketServer } = await imp("apps/game-server/node_modules/ws/wrapper.mjs");
const { createRealtimeTransport } = await imp("apps/game-server/src/transports/index.js");
const { MessageDispatcher } = await imp("apps/game-server/src/socket/MessageDispatcher.js");
const { HandleMessage } = await imp("apps/game-server/src/socket/messageHandlers/HandleMessage.js");
const { ConnectionRegistry } = await imp("apps/game-server/src/session/ConnectionRegistry.js");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the game-server side (real transport, a stub game) ----------
const configFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "turn-check-")), "transport.json");
fs.writeFileSync(configFile, JSON.stringify({ mode: "webrtc", webrtc: { iceServers: [], connectTimeoutMs: 8000 } }));
const registry = new ConnectionRegistry();
const transport = createRealtimeTransport({ configFile, watch: false });
const dispatcher = new MessageDispatcher(registry, transport.fastPath);
const applied = [];
const handler = new HandleMessage(
  { getRoomData: async () => ({ roomId: "TURN", phase: "PLAYING", host: "u1" }) },
  { forwardAction: async (room, userId, data) => {
    applied.push(data.sequence);
    dispatcher.sendTo(userId, "ACTION_RESULT", { roomId: "TURN", accepted: true, sequence: data.sequence, actionId: data.actionId });
    dispatcher.sendTo(userId, "MATCH_STATE_UPDATE", { matchId: "TURN", sequence: applied.length, gameState: { applied }, events: [], timestamp: Date.now() });
  } },
  {}, {}, null, transport.commands(),
);
transport.setMessageHandler(handler);

// the page + the sdk, and the websocket on the same port
const page = `<!doctype html><meta charset="utf-8"><script type="module">
import { SocketManager } from "/sdk/socketManager.js";
const params = JSON.parse(decodeURIComponent(location.hash.slice(1)));
const received = [];
const socket = new SocketManager({
  wsUrl: "ws://" + location.host + "/ws",
  onMessage: (m, via) => received.push([m.type, via]),
  rtcOptions: { iceServers: params.iceServers, rtcConfig: { iceTransportPolicy: "relay" } },
});
socket.connect(null);
window.check = async () => {
  const pc = socket.rtc.pc;
  const stats = pc ? [...(await pc.getStats()).values()] : [];
  const pair = stats.find((s) => s.type === "candidate-pair" && s.state === "succeeded");
  const cand = (id) => stats.find((s) => s.id === id);
  return { state: socket.rtc.state, localCandidates: [...new Set(stats.filter((s) => s.type === "local-candidate").map((s) => s.candidateType))],
    pair: pair && { local: cand(pair.localCandidateId)?.candidateType, remote: cand(pair.remoteCandidateId)?.candidateType, rttMs: Math.round(pair.currentRoundTripTime * 1000) },
    statesViaRtc: received.filter(([t, v]) => t === "MATCH_STATE_UPDATE" && v === "rtc").length };
};
window.act = () => { for (let s = 1; s <= 5; s++) socket.send({ type: "SEND_ACTION", sequence: s, timestamp: Date.now(), data: { actionId: "a" + s, sequence: s, payload: {} } }); };
</script>`;
const SDK = path.join(ROOT, "apps/shell/src/socket");
const server = http.createServer((req, res) => {
  const file = req.url.startsWith("/sdk/") ? path.join(SDK, path.basename(req.url)) : null;
  if (file && fs.existsSync(file)) {
    res.writeHead(200, { "content-type": "text/javascript" });
    return fs.createReadStream(file).pipe(res);
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(page);
});
const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  Object.assign(ws, { userId: "u1", roomId: "TURN" });
  registry.registerSocketConnection("u1", ws);
  ws.on("message", (d) => handler.handleMsg(ws, d));
  ws.on("close", () => transport.onSocketClosed(ws));
  ws.send(JSON.stringify({ type: "HANDSHAKE_COMPLETE", data: { reassumptionToken: "t" } }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

// ---------- headless chrome over the devtools protocol ----------
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "turn-check-chrome-"));
const debugPort = 9300 + Math.floor(Math.random() * 90);
const chrome = spawn(process.env.CHROME ?? "google-chrome", ["--headless=new", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
let target;
for (let i = 0; i < 60 && !target; i++) {
  await wait(200);
  try {
    target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === "page");
  } catch {}
}
if (!target) {
  console.error("could not start headless Chrome (set CHROME=<path to chrome/chromium>)");
  process.exit(2);
}
const cdpWs = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (cdpWs.onopen = r));
let id = 0;
const pending = new Map();
cdpWs.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) pending.get(m.id)(m);
};
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); cdpWs.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

const iceServers = [{ urls: [TURN_URL], username, credential }];
await cdp("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/#${encodeURIComponent(JSON.stringify({ iceServers }))}` });

let result;
const started = Date.now();
for (;;) {
  await wait(200);
  result = await ev("window.check?.()");
  if (result?.state === "ready" || Date.now() - started > 12000) break;
}
const setupMs = Date.now() - started;
let ok = result?.state === "ready";
console.log(`TURN server        ${TURN_URL} (${TURN_SECRET ? "short-lived credentials" : "static credentials"})`);
console.log(`browser            relay only; local candidates: ${result?.localCandidates?.join(", ") || "none"}`);
console.log(`channel            ${ok ? `open through TURN after ~${setupMs} ms (pair ${result.pair?.local} -> ${result.pair?.remote}, rtt ${result.pair?.rttMs} ms)` : `NOT open (state ${result?.state})`}`);
if (ok) {
  await ev("window.act()");
  for (let i = 0; i < 50 && (await ev("window.check()")).statesViaRtc < 5; i++) await wait(50);
  const after = await ev("window.check()");
  console.log(`over the relay     ${transport.getStats().fastIn} actions in, ${after.statesViaRtc} state updates out`);
  ok = applied.length === 5 && after.statesViaRtc === 5 && result.localCandidates.length > 0;
} else {
  console.log("\nno relayed channel. check: coturn running (docker logs gp-coturn: 'credentials ... are wrong'?),");
  console.log("the secret / credentials, --external-ip reachable, the relay udp ports published, the turn url and port.");
}
chrome.kill();
await transport.shutdown();
wss.close();
server.close();
console.log(ok ? "TURN CHECK PASSED" : "TURN CHECK FAILED");
process.exit(ok ? 0 : 1);

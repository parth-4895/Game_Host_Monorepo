// the realtime transport on the full stack, with the shell sdk as the client: a whole match in
// websocket mode and in webrtc mode. the mode is switched through packages/config/transport.json
// (the game-server watches it) and the file is restored afterwards
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { ROOT, imp } from "../helpers/paths.mjs";
import { requireStack, health, user, createRoom, ticket, wait } from "../helpers/stack.mjs";

const { RTCPeerConnection } = await imp("apps/game-server/node_modules/node-datachannel/dist/esm/polyfill/index.mjs");
const { SocketManager } = await imp("apps/shell/src/socket/socketManager.js");

const CONFIG = process.env.TRANSPORT_CONFIG ?? path.join(ROOT, "packages/config/transport.json");
const original = fs.readFileSync(CONFIG, "utf8");

async function setMode(mode) {
  const config = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
  if (config.mode !== mode) fs.writeFileSync(CONFIG, JSON.stringify({ ...config, mode }, null, 2) + "\n");
  for (let i = 0; i < 40; i++) {
    if ((await health()).transport.mode === mode) return true;
    await wait(100);
  }
  return false; // the game-server uses TRANSPORT_MODE / another TRANSPORT_CONFIG
}

function sdkPlayer(url) {
  const p = { received: [], via: [], rtc: "off", seq: 0 };
  p.socket = new SocketManager({
    wsUrl: url,
    onMessage: (m, via = "ws") => {
      p.received.push(m);
      p.via.push([m.type, via]);
    },
    rtcOptions: { PeerConnection: RTCPeerConnection, onStateChange: (s) => (p.rtc = s) },
  });
  p.until = async (fn, what, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; ) {
      if (fn()) return;
      await wait(20);
    }
    throw new Error(`timeout: ${what}`);
  };
  p.has = (type, pred = () => true) => p.received.some((m) => m.type === type && pred(m.data));
  p.move = (cell) => {
    const s = ++p.seq;
    p.socket.send({ type: "SEND_ACTION", sequence: s, timestamp: Date.now(), data: { actionId: `t${s}`, sequence: s, payload: { cell } } });
    return s;
  };
  p.socket.connect(null);
  return p;
}

async function playMatch() {
  const [alice, bob] = [await user("alice"), await user("bob")];
  const room = await createRoom(alice);
  const a = sdkPlayer(room.wsAuthUrl);
  await a.until(() => a.has("ROOM_JOINED"), "host joined");
  const b = sdkPlayer(await ticket(bob, room.roomId));
  await b.until(() => b.has("ROOM_JOINED"), "guest joined");
  for (const p of [a, b]) await p.until(() => ["ready", "disabled"].includes(p.rtc), "rtc settled");
  a.socket.send({ type: "START_MATCH", sequence: 0, timestamp: Date.now(), data: {} });
  for (const p of [a, b]) await p.until(() => p.has("MATCH_STATE_UPDATE", (d) => d.sequence === 0), "initial state");
  for (const [p, cell, version] of [[a, 0, 1], [b, 3, 2], [a, 1, 3], [b, 4, 4], [a, 2, 5]]) {
    const s = p.move(cell);
    await p.until(() => p.has("ACTION_RESULT", (d) => d.sequence === s), `result of ${cell}`);
    for (const q of [a, b]) await q.until(() => q.has("MATCH_STATE_UPDATE", (d) => d.sequence >= version), `state ${version}`);
  }
  for (const p of [a, b]) await p.until(() => p.has("MATCH_ENDED"), "match ended");
  const stats = (await health()).transport;
  for (const p of [a, b]) p.rtcAtEnd = p.rtc; // disconnect() resets it
  a.socket.disconnect();
  b.socket.disconnect();
  return { a, b, stats };
}
const viaOf = (p, type) => [...new Set(p.via.filter(([t]) => t === type).map(([, v]) => v))];

test.before(requireStack);
test.after(() => fs.writeFileSync(CONFIG, original));

test("websocket mode: the offer is refused, everything goes over the websocket", { timeout: 30000 }, async (t) => {
  if (!(await setMode("websocket"))) return t.skip("the game-server does not follow packages/config/transport.json");
  const { a, b } = await playMatch();
  for (const p of [a, b]) {
    assert.equal(p.rtcAtEnd, "disabled");
    assert.deepEqual(viaOf(p, "MATCH_STATE_UPDATE"), ["ws"]);
    assert.ok(!p.received.some((m) => m.type.startsWith("RTC_") || m.data?.code?.startsWith?.("E8")), "no signaling reaches the game");
  }
});

test("webrtc mode: channels open, state updates arrive over the channel, control stays on the websocket", { timeout: 30000 }, async (t) => {
  if (!(await setMode("webrtc"))) return t.skip("the game-server does not follow packages/config/transport.json");
  const before = (await health()).transport;
  const { a, b, stats } = await playMatch();
  for (const p of [a, b]) {
    assert.equal(p.rtcAtEnd, "ready");
    assert.deepEqual(viaOf(p, "MATCH_STATE_UPDATE"), ["rtc"]);
    for (const type of ["MATCH_JOINED", "ACTION_RESULT", "MATCH_ENDED"]) assert.deepEqual(viaOf(p, type), ["ws"], type);
  }
  assert.equal(stats.opened - before.opened, 2, "two channels opened");
  assert.ok(stats.fastIn - before.fastIn >= 5, "the moves came in over the channel");
  assert.equal(stats.fallbacks - before.fallbacks, 0);
});

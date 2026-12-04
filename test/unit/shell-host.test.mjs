// the shell host's bridge (apps/shell/src/host/GameSession.js): game frame (ConsoleSDK protocol)
// <-> platform api + game-server socket. A fake frame, api and socket drive it; everything the
// shell sends to the game is checked against the sdk's own schemas (packages/shared/schema.js).
import test from "node:test";
import assert from "node:assert/strict";
import { imp } from "../helpers/paths.mjs";

const { GameSession } = await imp("apps/shell/src/host/GameSession.js");
const { EventSchemas, ResponseSchemas, Opcode } = await imp("packages/shared/schema.js").then(async (s) => ({ ...s, ...(await imp("packages/shared/constants.js")) }));

const GAME = { gameId: "359e912b-0dbd-4481-8a4e-bbd18df20b78", name: "Flappy Duel", url: "http://localhost:4201/" };
const ORIGIN = "http://localhost:4201";
const releaseFixture=(id)=>({descriptorVersion:1,releaseId:id,gameId:GAME.gameId,version:'1.0.0',releaseHash:'a'.repeat(64),executionModel:'sync_state',sdkVersion:'^1.0.0',
  client:{entryUrl:`https://games.test/${id}/client/index.html`,sha256:'b'.repeat(64)},sandboxPermissions:{allowForms:false,allowPopups:false,allowSameOrigin:true}});
const ME = { id: "u-alice", email: "alice@test.local" };

function setup({ transport = "webrtc" } = {}) {
  const frame = { posted: [], postMessage(msg, origin) { this.posted.push({ msg, origin }); } };
  const api = {
    calls: [],
    async createRoom(gameId) { this.calls.push(["createRoom", gameId]); return { roomId: "ROOM01", wsAuthUrl: "ws://gs:3001/ws?token=t1" }; },
    async ticket(code) { this.calls.push(["ticket", code]); return { wsAuthUrl: "ws://gs:3001/ws?token=t2" }; },
    async leaveRoom(id) { this.calls.push(["leaveRoom", id]); return {}; },
    async kick(id, target) { this.calls.push(["kick", id, target]); return {}; },
    async energy() { this.calls.push(["energy"]); return { current: 4, max: 5, rechargeRatePerMinute: 0.2, nextRechargeAt: null, lastEnergyUpdatedAt: null }; },
    async inviteToRoom(code, friend) { this.calls.push(["inviteToRoom", code, friend]); return { invite: { id: "inv-1" } }; },
    async startSession(gameId) { this.calls.push(["startSession", gameId]); return { sessionId: `run-${this.calls.length}`, startedAt: 1 }; },
    async endSession(id, body) { this.calls.push(["endSession", id, body]); return { sessionId: id, durationMs: 1000, score: null }; },
  };
  const sockets = [];
  const createSocket = (opts) => {
    const sock = { opts, sent: [], webrtc: [], wsUrl: opts.wsUrl, connected: false, disconnected: false,
      connect() { this.connected = true; }, disconnect() { this.disconnected = true; },
      send(m) { this.sent.push(m); }, setWebrtc(on) { this.webrtc.push(on); },
      server(type, data, via = "ws") { opts.onMessage({ type, data }, via); } };
    sockets.push(sock);
    return sock;
  };
  const warnings = [];
  const log = { warn: (...a) => warnings.push(a.join(" ")), error: (...a) => warnings.push(a.join(" ")) };
  const session = new GameSession({ game: GAME, user: ME, api, createSocket, transport, log });
  // what the game (ConsoleSDK) receives
  const events = (evt) => frame.posted.filter((p) => p.msg[1]?.evt === evt).map((p) => p.msg[1].data);
  const replies = () => frame.posted.filter((p) => p.msg[1]?.nonce).map((p) => p.msg[1]);
  let n = 0;
  const fromGame = (opcode, data, { origin = ORIGIN, source = frame } = {}) => session.handleWindowMessage({ origin, source, data: [opcode, data] });
  const command = async (cmd, args = {}) => {
    const nonce = `n${++n}`;
    fromGame(Opcode.FRAME, { cmd, args, nonce });
    for (let i = 0; i < 100; i++) {
      const r = replies().find((x) => x.nonce === nonce);
      if (r) return r;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`no reply to ${cmd}`);
  };
  const handshake = () => fromGame(Opcode.HANDSHAKE, { v: 1, token: session.token, frameId: session.frameId, clientId: GAME.gameId, roomCode: null, sdkVersion: "1.0.0" });
  return { session, frame, api, sockets, events, replies, command, fromGame, handshake, warnings };
}

test('joining an older release replaces the iframe before any socket can use the wrong client',async()=>{
  const t=setup();t.handshake();
  const current='11111111-1111-4111-8111-111111111111',older='22222222-2222-4222-8222-222222222222';
  t.session.game={...GAME,releaseId:current};let handoff;
  t.session.onReleaseChanged=(release,context)=>{handoff={release,context};};
  t.api.ticket=async()=>({release:releaseFixture(older),wsAuthUrl:'ws://gs/ws?token=test'});
  const reply=await t.command('JOIN_ROOM',{roomCode:'room01'});
  assert.equal(reply.error.code,'RELEASE_SWITCHED');assert.equal(t.sockets.length,0);
  assert.equal(handoff.release.releaseId,older);assert.deepEqual(handoff.context,{roomCode:'ROOM01',autoJoin:true});
  t.session.dispose();
});

test('a stale create refreshes the descriptor instead of connecting a mismatched client',async()=>{
  const t=setup();t.handshake();let refreshed=false;
  t.session.game={...GAME,releaseId:'11111111-1111-4111-8111-111111111111'};
  t.api.createRoom=async()=>{throw Object.assign(new Error('release changed'),{code:'E6017'});};
  t.api.getRelease=async()=>releaseFixture('22222222-2222-4222-8222-222222222222');
  t.session.onReleaseChanged=()=>{refreshed=true;};
  await t.command('CREATE_ROOM',{isPrivate:true,maxPlayers:2});assert.equal(refreshed,true);assert.equal(t.sockets.length,0);t.session.dispose();
});

test('an SDK auto-join and release handoff share one ticket and socket',async()=>{
  const t=setup(),id='11111111-1111-4111-8111-111111111111';let tickets=0;
  t.session.game={...GAME,releaseId:id};t.session.resumeRoomCode='ROOM01';
  t.api.ticket=async()=>{tickets++;return {release:releaseFixture(id),wsAuthUrl:'ws://gs/ws?token=test'};};
  t.handshake();const joined=t.command('JOIN_ROOM',{roomCode:'ROOM01'});
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(tickets,1);assert.equal(t.sockets.length,1);
  t.sockets[0].server('ROOM_JOINED',{roomId:'ROOM01',room:room([ME.id]),timestamp:1});
  assert.equal((await joined).data.roomId,'ROOM01');t.session.dispose();
});
const room = (players, phase = "waiting") => ({ roomId: "ROOM01", phase, gameId: GAME.gameId, maxPlayer: 2, minPlayer: 2, players: players.map((p, i) => ({ playerId: p, isHost: i === 0 })), host: players[0] });
const tick = () => new Promise((r) => setTimeout(r, 0));

test("launch url carries frameId + a secret token; the first valid HANDSHAKE binds the frame and gets READY", () => {
  const t = setup();
  const url = new URL(t.session.launchUrl());
  assert.equal(url.origin, ORIGIN);
  assert.equal(url.searchParams.get("frameId"), t.session.frameId);
  assert.equal(url.searchParams.get("token"), t.session.token);

  // wrong origin / wrong token / another frame's id: ignored
  t.fromGame(Opcode.HANDSHAKE, { v: 1, token: t.session.token, frameId: t.session.frameId, clientId: GAME.gameId, roomCode: null, sdkVersion: "1.0.0" }, { origin: "http://evil.test" });
  t.fromGame(Opcode.HANDSHAKE, { v: 1, token: "x".repeat(48), frameId: t.session.frameId, clientId: GAME.gameId, roomCode: null, sdkVersion: "1.0.0" });
  assert.equal(t.frame.posted.length, 0);

  t.handshake();
  const [ready] = t.events("READY");
  assert.ok(EventSchemas.READY.safeParse(ready).success);
  assert.equal(ready.player.userId, ME.id);
  assert.equal(ready.player.displayName, "alice");
  assert.equal(t.frame.posted[0].origin, ORIGIN, "posts only to the game's origin");
  assert.deepEqual(t.frame.posted[0].msg[0], Opcode.FRAME);
});

test("commands before READY, unknown commands and bad args are refused in the sdk's error shape", async () => {
  const t = setup();
  // before the handshake the frame is not bound yet: nothing is answered at all
  t.fromGame(Opcode.FRAME, { cmd: "GET_USER", args: {}, nonce: "early" });
  assert.equal(t.replies().length, 0);
  t.handshake();
  assert.equal((await t.command("PURCHASE_ITEM", { itemId: "x" })).error.code, "UNKNOWN_COMMAND");
  assert.equal((await t.command("JOIN_ROOM", { roomCode: "" })).error.code, "INVALID_SCHEMA");
  const me = await t.command("GET_USER");
  assert.ok(ResponseSchemas.GET_USER.safeParse(me.data).success);
});

test("CREATE_ROOM: api room + ticket, socket with the player's transport choice, reply after ROOM_JOINED", async () => {
  const t = setup({ transport: "websocket" });
  t.handshake();
  const pending = t.command("CREATE_ROOM", { isPrivate: true, maxPlayers: 2 });
  await tick();
  assert.deepEqual(t.api.calls[0], ["createRoom", GAME.gameId]);
  const sock = t.sockets[0];
  assert.equal(sock.opts.wsUrl, "ws://gs:3001/ws?token=t1");
  assert.equal(sock.opts.rtcOptions.enabled, false, "websocket chosen: no webrtc offer");
  sock.server("HANDSHAKE_COMPLETE", { reassumptionToken: "resume1" });
  assert.equal(sock.wsUrl, "ws://gs:3001/ws?resume=resume1", "reconnects use the reassumption token");
  sock.server("ROOM_JOINED", { roomId: "ROOM01", room: room([ME.id]), timestamp: 1 });
  const r = await pending;
  assert.deepEqual(r.data, { roomId: "ROOM01", roomCode: "ROOM01", isPrivate: true });
  assert.ok(ResponseSchemas.CREATE_ROOM.safeParse(r.data).success);

  const state = await t.command("GET_ROOM_STATE");
  assert.ok(ResponseSchemas.GET_ROOM_STATE.safeParse(state.data).success);
  assert.equal(state.data.hostId, ME.id);
  assert.equal(state.data.matchInProgress, false);

  t.session.setTransport("webrtc");
  assert.deepEqual(sock.webrtc, [true], "the switch reaches the socket");
});

test("JOIN_ROOM refusals come back with the sdk error codes", async () => {
  const t = setup();
  t.handshake();
  t.api.ticket = async () => { const { ShellError } = await imp("apps/shell/src/host/GameSession.js"); throw new ShellError("ROOM_FULL", "E2002: that room is full"); };
  const r = await t.command("JOIN_ROOM", { roomCode: "abcd12" });
  assert.equal(r.error.code, "ROOM_FULL");
  assert.match(r.error.message, /E2002/);
});

async function inRoom(t, players = [ME.id, "u-bob"]) {
  t.handshake();
  const p = t.command("JOIN_ROOM", { roomCode: "room01" });
  await tick();
  const sock = t.sockets.at(-1);
  sock.server("ROOM_JOINED", { roomId: "ROOM01", room: room(players), timestamp: 1 });
  const r = await p;
  assert.deepEqual(t.api.calls.at(-1), ["ticket", "ROOM01"], "codes are upper-cased");
  return { sock, reply: r };
}

test("room events become the sdk's ROOM_* events (valid against EventSchemas)", async () => {
  const t = setup();
  const { sock, reply } = await inRoom(t, ["u-bob"]);
  assert.ok(ResponseSchemas.JOIN_ROOM.safeParse(reply.data).success);
  sock.server("ROOM_PLAYER_JOINED", { roomId: "ROOM01", userId: ME.id, room: room(["u-bob", ME.id]), timestamp: 2 });
  sock.server("ROOM_PLAYER_LEFT", { roomId: "ROOM01", userId: "u-carol", timestamp: 3 });
  sock.server("ROOM_PLAYER_KICKED", { roomId: "ROOM01", userId: "u-dave", reason: null, timestamp: 4 });
  for (const evt of ["ROOM_PLAYER_JOINED", "ROOM_STATE_UPDATE", "ROOM_PLAYER_LEFT", "ROOM_PLAYER_KICKED"]) {
    const list = t.events(evt);
    assert.ok(list.length > 0, evt);
    for (const e of list) assert.ok(EventSchemas[evt].safeParse(e).success, evt);
  }
  assert.equal(t.warnings.length, 0, t.warnings.join("\n"));
});

test("a match: START_MATCH resolves on MATCH_JOINED, which carries the initial state; states and actions flow", async () => {
  const t = setup();
  const { sock } = await inRoom(t);
  const start = t.command("START_MATCH", {});
  await tick();
  assert.equal(sock.sent.at(-1).type, "START_MATCH");
  sock.server("MATCH_JOINED", { matchId: "ROOM01", roomCode: "ROOM01", gameId: GAME.gameId, playerIds: [ME.id, "u-bob"], startedAt: 10 });
  assert.equal(t.events("MATCH_JOINED").length, 0, "waits for the initial state");
  sock.server("MATCH_STATE_UPDATE", { matchId: "ROOM01", sequence: 0, gameState: { phase: "countdown" }, events: [], timestamp: 11 }, "rtc");
  const s = await start;
  assert.deepEqual(s.data, { matchId: "ROOM01" });
  const [joined] = t.events("MATCH_JOINED");
  assert.ok(EventSchemas.MATCH_JOINED.safeParse(joined).success);
  assert.deepEqual(joined.initialState, { phase: "countdown" });
  assert.equal(t.frame.posted.findIndex((p) => p.msg[1].evt === "MATCH_JOINED") < t.frame.posted.findIndex((p) => p.msg[1].evt === "MATCH_STATE_UPDATE"), true, "joined before the first state");
  assert.equal(t.session.status.via, "rtc");

  const act = t.command("SEND_ACTION", { actionId: "flap", sequence: 1, payload: { flap: true } });
  await tick();
  assert.deepEqual(sock.sent.at(-1).data, { actionId: "flap", sequence: 1, payload: { flap: true } });
  sock.server("ACTION_RESULT", { roomId: "ROOM01", accepted: true, sequence: 1, actionId: "flap" });
  const a = await act;
  assert.deepEqual(a.data, { accepted: true, sequence: 1 });

  const bad = t.command("SEND_ACTION", { actionId: "flap", sequence: 2, payload: { flap: true } });
  await tick();
  sock.server("ACTION_RESULT", { roomId: "ROOM01", accepted: false, sequence: 2, actionId: "flap", errorCode: "E3007", reason: "Your bird is out" });
  const b = await bad;
  assert.deepEqual(b.data, { accepted: false, sequence: 2, errorCode: "E3007", reason: "Your bird is out" });
  assert.ok(ResponseSchemas.SEND_ACTION.safeParse(b.data).success);

  sock.server("MATCH_ENDED", { matchId: "ROOM01", reason: "completed", result: { winnerId: ME.id }, endedAt: 20 });
  const [ended] = t.events("MATCH_ENDED");
  assert.ok(EventSchemas.MATCH_ENDED.safeParse(ended).success);
  assert.equal(t.warnings.length, 0, t.warnings.join("\n"));
});

test("a server ERROR rejects the command waiting for it (START_MATCH alone -> E2007)", async () => {
  const t = setup();
  const { sock } = await inRoom(t, [ME.id]);
  const start = t.command("START_MATCH", {});
  await tick();
  sock.server("ERROR", { code: "E2007" });
  const r = await start;
  assert.match(r.error.message, /E2007/);
});

test("messages of another room and invalid server messages are dropped", async () => {
  const t = setup();
  const { sock } = await inRoom(t);
  const before = t.frame.posted.length;
  sock.server("ROOM_PLAYER_LEFT", { roomId: "OTHER1", userId: "u-bob", timestamp: 5 });
  sock.server("MATCH_STATE_UPDATE", { matchId: "ROOM01", sequence: -1, gameState: {}, timestamp: 1 });
  assert.equal(t.frame.posted.length, before);
  assert.ok(t.warnings.some((w) => w.includes("invalid MATCH_STATE_UPDATE")));
});

test("closing: deleted_by_host reaches the game as DISCONNECTED (not in the sdk's ROOM_CLOSED enum), host_left as ROOM_CLOSED", async () => {
  const t = setup();
  const { sock } = await inRoom(t);
  sock.server("ROOM_CLOSED", { roomId: "ROOM01", reason: "deleted_by_host", timestamp: 6 });
  assert.equal(t.events("ROOM_CLOSED").length, 0);
  sock.opts.onMessage({ __internal: true, type: "DISCONNECTED", data: { canReconnect: false, reason: "room_closed", code: 4004 } });
  const [d] = t.events("DISCONNECTED");
  assert.deepEqual(d, { code: 4004, reason: "deleted_by_host", canReconnect: false });
  assert.ok(EventSchemas.DISCONNECTED.safeParse(d).success);

  const t2 = setup();
  const { sock: s2 } = await inRoom(t2);
  s2.server("ROOM_CLOSED", { roomId: "ROOM01", reason: "host_left", timestamp: 6 });
  assert.ok(EventSchemas.ROOM_CLOSED.safeParse(t2.events("ROOM_CLOSED")[0]).success);
});

test("LEAVE_ROOM disconnects and tells the api; dispose closes the frame", async () => {
  const t = setup();
  const { sock } = await inRoom(t);
  const r = await t.command("LEAVE_ROOM", {});
  assert.deepEqual(r.data, { success: true });
  assert.equal(sock.disconnected, true);
  assert.deepEqual(t.api.calls.at(-1), ["leaveRoom", "ROOM01"]);
  t.session.dispose("bye");
  assert.deepEqual(t.frame.posted.at(-1).msg, [Opcode.CLOSE, { reason: "bye" }]);
});

test("singleplayer: START_SESSION / END_SESSION go to the api, a second start abandons the open run, dispose closes it", async () => {
  const t = setup();
  t.handshake();
  const ended = await t.command("END_SESSION", { completed: true });
  assert.equal(ended.error.code, "SESSION_NOT_FOUND", "no run open yet");

  const first = await t.command("START_SESSION", {});
  assert.ok(ResponseSchemas.START_SESSION.safeParse(first.data).success);
  assert.deepEqual(t.api.calls.at(-1), ["startSession", GAME.gameId]);

  const second = await t.command("START_SESSION", {});
  assert.deepEqual(t.api.calls.find((c) => c[0] === "endSession"), ["endSession", first.data.sessionId, { completed: false }], "the first run is abandoned");

  const done = await t.command("END_SESSION", { completed: true, score: 42 });
  assert.ok(ResponseSchemas.END_SESSION.safeParse(done.data).success);
  assert.deepEqual(t.api.calls.at(-1), ["endSession", second.data.sessionId, { completed: true, score: 42 }]);

  await t.command("START_SESSION", {});
  const open = t.session.playSessionId;
  t.session.dispose("bye");
  assert.deepEqual(t.api.calls.at(-1), ["endSession", open, { completed: false }], "closing the game abandons the open run");
});

test("ENERGY_STATUS comes from the api; SEND_INVITE needs a room and invites into it", async () => {
  const t = setup();
  t.handshake();
  const energy = await t.command("ENERGY_STATUS");
  assert.ok(ResponseSchemas.ENERGY_STATUS.safeParse(energy.data).success);

  const early = await t.command("SEND_INVITE", { friendUserId: "u-bob" });
  assert.equal(early.error.code, "PLAYER_NOT_IN_ROOM");

  const t2 = setup();
  await inRoom(t2, [ME.id]);
  const r = await t2.command("SEND_INVITE", { friendUserId: "u-bob" });
  assert.deepEqual(r.data, { success: true, inviteId: "inv-1" });
  assert.deepEqual(t2.api.calls.at(-1), ["inviteToRoom", "ROOM01", "u-bob"]);
});

test("START_MATCHMAKING: queued, polled until matched, then the room is joined and the game told (ROOM_JOINED)", async () => {
  const t = setup();
  const polls = [{ status: "waiting" }, { status: "matched", roomId: "ROOM01", wsAuthUrl: "ws://gs:3001/ws?token=t3" }];
  t.api.startMatchmaking = async (gameId, criteria) => { t.api.calls.push(["startMatchmaking", gameId, criteria]); return { ticketId: "tk1", estimatedWaitSeconds: null, pollIntervalMs: 1 }; };
  t.api.pollMatchmaking = async (id) => { t.api.calls.push(["pollMatchmaking", id]); return polls.shift() ?? { status: "waiting" }; };
  t.handshake();

  const r = await t.command("START_MATCHMAKING", { criteria: { mode: "duel" } });
  assert.deepEqual(r.data, { ticketId: "tk1", estimatedWaitSeconds: null });
  assert.ok(ResponseSchemas.START_MATCHMAKING.safeParse(r.data).success);
  assert.deepEqual(t.api.calls.at(0), ["startMatchmaking", GAME.gameId, { mode: "duel" }]);

  const busy = await t.command("JOIN_ROOM", { roomCode: "abcd12" });
  assert.equal(busy.error.code, "GAME_ALREADY_STARTED", "no own room while queued");

  for (let i = 0; i < 50 && t.sockets.length === 0; i++) await new Promise((res) => setTimeout(res, 5));
  const sock = t.sockets.at(-1);
  assert.equal(sock.wsUrl, "ws://gs:3001/ws?token=t3");
  sock.server("ROOM_JOINED", { roomId: "ROOM01", room: room([ME.id, "u-bob"]), timestamp: 1 });
  await tick();

  const [joined] = t.events("ROOM_JOINED");
  assert.ok(EventSchemas.ROOM_JOINED.safeParse(joined).success);
  assert.equal(joined.roomId, "ROOM01");
  assert.ok(EventSchemas.ROOM_STATE_UPDATE.safeParse(t.events("ROOM_STATE_UPDATE").at(-1)).success);
  assert.equal(t.session.matchmaking, null);
});

test("CANCEL_MATCHMAKING stops polling and cancels the ticket; without one it answers success false", async () => {
  const t = setup();
  t.api.startMatchmaking = async () => ({ ticketId: "tk1", estimatedWaitSeconds: null, pollIntervalMs: 60_000 });
  t.api.cancelMatchmaking = async (id) => { t.api.calls.push(["cancelMatchmaking", id]); return { success: true }; };
  t.handshake();

  assert.deepEqual((await t.command("CANCEL_MATCHMAKING")).data, { success: false });
  await t.command("START_MATCHMAKING", {});
  const r = await t.command("CANCEL_MATCHMAKING");
  assert.deepEqual(r.data, { success: true });
  assert.deepEqual(t.api.calls.at(-1), ["cancelMatchmaking", "tk1"]);
  assert.equal(t.session.matchmaking, null);
});

test("player profiles come from the api; the game gets a fresh ROOM_STATE_UPDATE once they arrive", async () => {
  const t = setup();
  t.api.getUser = async () => ({ userId: ME.id, username: "alice", displayName: "Alice A.", avatarUrl: "https://cdn.test/a.png", level: 7, isGuest: false });
  t.api.getPublicProfile = async (id) => ({ userId: id, username: "bobby", displayName: "", avatarUrl: "not a url", level: 3 });
  const { sock } = await inRoom(t);
  await tick();
  await tick();

  const latest = t.events("ROOM_STATE_UPDATE").at(-1);
  assert.ok(EventSchemas.ROOM_STATE_UPDATE.safeParse(latest).success);
  const byId = Object.fromEntries(latest.players.map((p) => [p.userId, p]));
  assert.equal(byId[ME.id].displayName, "Alice A.");
  assert.equal(byId[ME.id].level, 7);
  assert.equal(byId["u-bob"].displayName, "bobby", "falls back to the username");
  assert.equal(byId["u-bob"].avatarUrl, null, "only http(s) avatars pass the sdk schema");

  const me = await t.command("GET_USER");
  assert.equal(me.data.player.displayName, "Alice A.");
  sock.server("ROOM_PLAYER_JOINED", { roomId: "ROOM01", userId: "u-carol", room: room([ME.id, "u-bob", "u-carol"]), timestamp: 3 });
  assert.equal(t.events("ROOM_PLAYER_JOINED").at(-1).player.displayName, "player-u-ca", "not loaded yet: the short name");
});

// losing the connection and coming back (reassumption token), ghosts, leaving a match
import test from "node:test";
import assert from "node:assert/strict";
import { requireStack, api, user, createRoom, connect, startedMatch, closeAll, wait, GAME_SERVER_URL } from "../helpers/stack.mjs";

test.before(requireStack);
const wsBase = GAME_SERVER_URL.replace(/^http/, "ws");
const tokenOf = (c) => c.messages.findLast((m) => m.type === "HANDSHAKE_COMPLETE").data.reassumptionToken;

test("reconnect with the reassumption token: a snapshot of the running match, then play on", async () => {
  const { a, b } = await startedMatch();
  await a.result(a.move(0));
  const token = tokenOf(b);
  await b.close();

  const b2 = await connect(`${wsBase}/ws?resume=${token}`);
  await b2.expect("HANDSHAKE_COMPLETE");
  const snap = await b2.expect("MATCH_STATE_UPDATE", (d) => d.snapshot === true);
  assert.equal(snap.gameState.board[0], "X");
  b2.seq = b.seq;
  assert.equal((await b2.result(b2.move(4))).accepted, true);
  await a.expect("MATCH_STATE_UPDATE", (d) => d.gameState.board[4] === "O");
  closeAll(a, b2);
});

test("a reassumption token works once (E1004); the new handshake brings a new one", async () => {
  const { a, b } = await startedMatch();
  const token = tokenOf(b);
  await b.close();
  const b2 = await connect(`${wsBase}/ws?resume=${token}`);
  await b2.expect("HANDSHAKE_COMPLETE");
  assert.notEqual(tokenOf(b2), token);
  await b2.close();
  await assert.rejects(connect(`${wsBase}/ws?resume=${token}`), (e) => e.status === 401 && e.code === "E1004");
  closeAll(a);
});

test("a short drop is invisible to the other player (soft ghost)", async () => {
  const { a, b } = await startedMatch();
  const token = tokenOf(b);
  b.terminate();
  await wait(1000);
  const b2 = await connect(`${wsBase}/ws?resume=${token}`);
  await b2.expect("MATCH_STATE_UPDATE", (d) => d.snapshot === true);
  assert.equal(await a.gets("PLAYER_CONNECTION_LOST", () => true, 300), false);
  closeAll(a, b2);
});

test("gone longer than the soft-ghost window: the other player is told, and told again on return", { timeout: 30000 }, async () => {
  const { a, b, guest, roomId } = await startedMatch();
  const token = tokenOf(b);
  b.terminate();
  const ours = (d) => d.roomId === roomId; // see the cross-room test below
  const lost = await a.expect("PLAYER_CONNECTION_LOST", ours, 15000); // SOFT_GHOST_MS 9s
  assert.equal(lost.userId, guest.id);
  const b2 = await connect(`${wsBase}/ws?resume=${token}`);
  await b2.expect("MATCH_STATE_UPDATE", (d) => d.snapshot === true);
  assert.equal((await a.expect("PLAYER_CONNECTION_RESTORED", ours)).userId, guest.id);
  closeAll(a, b2);
});

test("LEAVE_MATCH: MATCH_LEFT + socket closed (4002) for the leaver, PLAYER_LEFT + forfeit win for the other", async () => {
  const { a, b, guest, host, roomId } = await startedMatch();
  b.send("LEAVE_MATCH");
  assert.equal((await b.expect("MATCH_LEFT")).reason, "voluntary");
  assert.equal((await b.closed).code, 4002);
  assert.equal((await a.expect("PLAYER_LEFT")).userId, guest.id);
  const ended = await a.expect("MATCH_ENDED");
  assert.deepEqual([ended.result.winnerId, ended.result.reason], [host.id, "forfeit"]);

  const back = await api(guest, "POST", `/api/rooms/${roomId}/ticket`);
  assert.deepEqual([back.status, back.body.code], [409, "E2004"], "a player who left never gets back in");
  closeAll(a);
});

test("leaving through the api (POST /api/rooms/:id/leave) during a match works the same", async () => {
  const { a, b, guest, roomId } = await startedMatch();
  const res = await api(guest, "POST", `/api/rooms/${roomId}/leave`);
  assert.equal(res.status, 200);
  assert.equal((await b.closed).code, 4002);
  await a.expect("MATCH_ENDED");
  closeAll(a);
});

// the dispatcher sends by user id: events of a room the user is still part of reach whatever
// socket the user has now, even one of another room (the client would have to filter by roomId)
test("a socket only gets the events of its own room", { todo: "MessageDispatcher routes by userId only" }, async () => {
  const m = await startedMatch("alice", "bob");
  await m.a.close(); // alice walks away from room A (soft ghost there)
  const roomB = await createRoom(await user("alice"));
  const a2 = await connect(roomB.wsAuthUrl);
  await a2.expect("ROOM_JOINED");
  m.b.send("LEAVE_MATCH"); // room A: PLAYER_LEFT + MATCH_ENDED go to alice
  await wait(1000);
  const leaked = a2.messages.filter((x) => (x.data?.roomId ?? x.data?.matchId) === m.roomId).map((x) => x.type);
  closeAll(a2);
  assert.deepEqual(leaked, [], `room ${m.roomId} events on the room ${roomB.roomId} socket`);
});

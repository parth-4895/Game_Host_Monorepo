// a match through the whole pipeline (game-server main -> redis bus -> worker -> back):
// start rules, moves, every kind of refused action, resync, win and draw
import test from "node:test";
import assert from "node:assert/strict";
import { requireStack, user, createRoom, connect, twoPlayers, startedMatch, closeAll } from "../helpers/stack.mjs";

test.before(requireStack);

test("START_MATCH: only the host (E2005), not alone (E2007)", async () => {
  const alone = await createRoom(await user("alice"));
  const a0 = await connect(alone.wsAuthUrl);
  await a0.expect("ROOM_JOINED");
  a0.send("START_MATCH");
  assert.equal((await a0.expect("ERROR")).code, "E2007");
  closeAll(a0);

  const { a, b } = await twoPlayers();
  b.send("START_MATCH");
  assert.equal((await b.expect("ERROR")).code, "E2005");
  closeAll(a, b);
});

test("start: both get MATCH_JOINED, then their initial state (sequence 0), host plays X", async () => {
  const { a, b, host, guest } = await startedMatch();
  const state = a.messages.find((m) => m.type === "MATCH_STATE_UPDATE").data;
  assert.deepEqual(state.gameState.board, Array(9).fill(null));
  assert.equal(state.gameState.players.X, host.id);
  assert.equal(state.gameState.players.O, guest.id);
  assert.equal(state.gameState.turn, host.id);
  const joined = b.messages.find((m) => m.type === "MATCH_JOINED").data;
  assert.deepEqual(joined.playerIds, [host.id, guest.id]);
  closeAll(a, b);
});

test("a move: ACTION_RESULT to the mover, the new state (sequence 1) to both", async () => {
  const { a, b } = await startedMatch();
  const s = a.move(4);
  assert.equal((await a.result(s)).accepted, true);
  for (const c of [a, b]) {
    const st = await c.expect("MATCH_STATE_UPDATE", (d) => d.sequence === 1);
    assert.equal(st.gameState.board[4], "X");
    assert.deepEqual(st.events[0].type, "MARK_PLACED");
  }
  assert.equal(await b.gets("ACTION_RESULT"), false, "only the mover gets the result");
  closeAll(a, b);
});

test("refused actions: out of turn E3007, taken cell E3007, bad payload E3006, old sequence E3005", async () => {
  const { a, b } = await startedMatch();
  const early = b.move(0);
  const r1 = await b.result(early);
  assert.deepEqual([r1.accepted, r1.errorCode, r1.reason], [false, "E3007", "Not your turn"]);

  await a.result(a.move(0));
  const taken = await b.result(b.move(0));
  assert.deepEqual([taken.errorCode, taken.reason], ["E3007", "Cell is already taken"]);

  b.send("SEND_ACTION", { actionId: "bad", sequence: ++b.seq, payload: { cell: 42 } }, b.seq);
  assert.equal((await b.result(b.seq)).errorCode, "E3006");

  const old = await b.result(b.move(4, 1)); // sequence 1 was used by the out-of-turn move
  assert.equal(old.errorCode, "E3005");
  assert.equal(await a.gets("MATCH_STATE_UPDATE", (d) => d.sequence > 1), false, "refused actions change nothing");
  closeAll(a, b);
});

test("GET_MATCH returns the full state as a snapshot", async () => {
  const { a, b } = await startedMatch();
  await a.result(a.move(8));
  await b.expect("MATCH_STATE_UPDATE", (d) => d.sequence === 1);
  b.send("GET_MATCH");
  const snap = await b.expect("MATCH_STATE_UPDATE", (d) => d.snapshot === true);
  assert.equal(snap.sequence, 1);
  assert.equal(snap.gameState.board[8], "X");
  closeAll(a, b);
});

async function play(a, b, moves) {
  for (const [who, cell] of moves) {
    const c = who === "a" ? a : b;
    const r = await c.result(c.move(cell));
    assert.equal(r.accepted, true, `move ${cell}: ${r.errorCode}`);
  }
}

test("win: MATCH_ENDED to both with the winner, then the room refuses moves (E2006)", async () => {
  const { a, b, host } = await startedMatch();
  await play(a, b, [["a", 0], ["b", 3], ["a", 1], ["b", 4], ["a", 2]]);
  for (const c of [a, b]) {
    const ended = await c.expect("MATCH_ENDED");
    assert.equal(ended.result.winnerId, host.id);
    assert.equal(ended.result.reason, "line");
  }
  const after = await b.result(b.move(8));
  assert.equal(after.errorCode, "E2006");
  closeAll(a, b);
});

test("draw: MATCH_ENDED with no winner", async () => {
  const { a, b } = await startedMatch();
  await play(a, b, [["a", 0], ["b", 1], ["a", 2], ["b", 4], ["a", 3], ["b", 5], ["a", 7], ["b", 6], ["a", 8]]);
  const ended = await a.expect("MATCH_ENDED");
  assert.equal(ended.result.winnerId, null);
  assert.equal(ended.result.reason, "draw");
  closeAll(a, b);
});

test("two matches at the same time do not see each other's moves", async () => {
  const m1 = await startedMatch("alice", "bob");
  const m2 = await startedMatch("carol", "dave");
  await m1.a.result(m1.a.move(0));
  await m2.a.result(m2.a.move(8));
  const s1 = await m1.b.expect("MATCH_STATE_UPDATE", (d) => d.sequence === 1);
  const s2 = await m2.b.expect("MATCH_STATE_UPDATE", (d) => d.sequence === 1);
  assert.deepEqual([s1.gameState.board[0], s1.gameState.board[8]], ["X", null]);
  assert.deepEqual([s2.gameState.board[0], s2.gameState.board[8]], [null, "X"]);
  closeAll(m1.a, m1.b, m2.a, m2.b);
});

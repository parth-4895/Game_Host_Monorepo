// joining over the websocket: tickets are single use, bad upgrades are refused with a code,
// the room fills up, players see each other
import test from "node:test";
import assert from "node:assert/strict";
import { requireStack, user, api, createRoom, ticket, connect, twoPlayers, closeAll, GAME_SERVER_URL } from "../helpers/stack.mjs";

test.before(requireStack);
const wsBase = GAME_SERVER_URL.replace(/^http/, "ws");

test("host connects: HANDSHAKE_COMPLETE (reassumption token) then ROOM_JOINED", async () => {
  const alice = await user("alice");
  const room = await createRoom(alice);
  const a = await connect(room.wsAuthUrl);
  const hs = await a.expect("HANDSHAKE_COMPLETE");
  assert.match(hs.reassumptionToken, /^[0-9a-f]{64}$/);
  const joined = await a.expect("ROOM_JOINED");
  assert.equal(joined.roomId, room.roomId);
  assert.equal(joined.room.host, alice.id);
  assert.equal(a.messages[0].type, "HANDSHAKE_COMPLETE", "the handshake comes first");
  closeAll(a);
});

test("a ticket works once: the second use is refused (401 E1003)", async () => {
  const room = await createRoom(await user("alice"));
  const a = await connect(room.wsAuthUrl);
  await assert.rejects(connect(room.wsAuthUrl), (e) => e.status === 401 && e.code === "E1003");
  closeAll(a);
});

test("bad upgrades: no token (E1002), made-up token (E1003), wrong path (E1001)", async () => {
  await assert.rejects(connect(`${wsBase}/ws`), (e) => e.code === "E1002");
  await assert.rejects(connect(`${wsBase}/ws?token=${"0".repeat(64)}`), (e) => e.code === "E1003");
  await assert.rejects(connect(`${wsBase}/other?token=x`), (e) => e.code === "E1001");
});

test("the guest joins: its ROOM_JOINED lists both players, the room is then full (409 E2002)", async () => {
  const { a, b, roomId, host, guest } = await twoPlayers();
  const joined = b.messages.find((m) => m.type === "ROOM_JOINED").data;
  assert.deepEqual(joined.room.players.map((p) => p.playerId).sort(), [host.id, guest.id].sort());
  const third = await api(await user("carol"), "POST", `/api/rooms/${roomId}/ticket`);
  assert.deepEqual([third.status, third.body.code], [409, "E2002"]);
  closeAll(a, b);
});

// the shell expects it (socketDispatcher ShellScopedEvents), the game-server does not send it yet
test("the host is told when a guest joins (ROOM_PLAYER_JOINED)", { todo: "not implemented in the game-server" }, async () => {
  const { a, b, guest } = await twoPlayers();
  try {
    await a.expect("ROOM_PLAYER_JOINED", (d) => d.userId === guest.id || d.playerId === guest.id, 1500);
  } finally {
    closeAll(a, b);
  }
});

test("a player can get a new ticket for their own room (rejoin before the match)", async () => {
  const { a, b, roomId, guest } = await twoPlayers();
  await b.close();
  const again = await connect(await ticket(guest, roomId));
  await again.expect("ROOM_JOINED");
  closeAll(a, again);
});

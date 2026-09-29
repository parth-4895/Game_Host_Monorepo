// room commands from the api (redis stream -> game-server): leave, kick, delete
import test from "node:test";
import assert from "node:assert/strict";
import { requireStack, api, twoPlayers, startedMatch, closeAll } from "../helpers/stack.mjs";

test.before(requireStack);

test("a guest leaves a waiting room: the host is told, the guest's socket closes (4002)", async () => {
  const { a, b, guest, roomId } = await twoPlayers();
  const res = await api(guest, "POST", `/api/rooms/${roomId}/leave`);
  assert.equal(res.status, 200);
  assert.equal((await b.closed).code, 4002);
  assert.equal((await a.expect("ROOM_PLAYER_LEFT")).userId, guest.id);
  closeAll(a);
});

test("the host leaves a waiting room: the room is closed for everyone (4004)", async () => {
  const { a, b, host, roomId } = await twoPlayers();
  await api(host, "POST", `/api/rooms/${roomId}/leave`);
  assert.equal((await b.expect("ROOM_CLOSED")).reason, "host_left");
  assert.equal((await b.closed).code, 4004);
  assert.equal((await a.closed).code, 4004);
});

test("kick: host only (E2005), not yourself (E2010), the kicked player is told and closed (4003)", async () => {
  const { a, b, host, guest, roomId } = await twoPlayers();
  const byGuest = await api(guest, "POST", `/api/rooms/${roomId}/kick`, { targetUserId: host.id });
  assert.equal(byGuest.body.code, "E2005");
  const self = await api(host, "POST", `/api/rooms/${roomId}/kick`, { targetUserId: host.id });
  assert.equal(self.body.code, "E2010");

  const res = await api(host, "POST", `/api/rooms/${roomId}/kick`, { targetUserId: guest.id, reason: "test" });
  assert.equal(res.status, 200);
  assert.equal((await b.expect("ROOM_PLAYER_KICKED")).userId, guest.id);
  assert.equal((await b.closed).code, 4003);
  assert.equal((await a.expect("ROOM_PLAYER_KICKED")).reason, "test");
  closeAll(a);
});

test("no kicking or deleting during a match (E2006)", async () => {
  const { a, b, host, guest, roomId } = await startedMatch();
  const kick = await api(host, "POST", `/api/rooms/${roomId}/kick`, { targetUserId: guest.id });
  assert.equal(kick.body.code, "E2006");
  const del = await api(host, "DELETE", `/api/rooms/${roomId}`);
  assert.equal(del.body.code, "E2006");
  closeAll(a, b);
});

test("delete: host only; everyone gets ROOM_CLOSED, and the room cannot be joined afterwards", async () => {
  const { a, b, host, guest, roomId } = await twoPlayers();
  assert.equal((await api(guest, "DELETE", `/api/rooms/${roomId}`)).body.code, "E2005");
  assert.equal((await api(host, "DELETE", `/api/rooms/${roomId}`)).status, 200);
  for (const c of [a, b]) assert.equal((await c.expect("ROOM_CLOSED")).reason, "deleted_by_host");
  const again = await api(guest, "POST", `/api/rooms/${roomId}/ticket`);
  assert.ok(["E2001", "E2003"].includes(again.body.code), `got ${again.status} ${again.body.code}`);
});

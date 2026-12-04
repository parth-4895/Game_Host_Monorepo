import assert from "node:assert/strict";
import test from "node:test";
import { AppError, Errors } from "../../packages/errors/index.js";
import { executeCommand } from "../../apps/game-server/src/commands/executeCommand.js";

test("executeCommand runs room commands and returns ok with data", async () => {
  const executed = [];
  const fakeHandler = {
    run: async ({ command, userId, roomId, payload }) => {
      executed.push({ command, userId, roomId, payload });
      return { command, executed: true };
    },
  };

  const commandsToTest = [
    { command: "CREATE_ROOM", userId: "u1", payload: { gameId: "g1" } },
    { command: "LEAVE_ROOM", userId: "u1", roomId: "R1", payload: "{}" },
    { command: "KICK_PLAYER", userId: "u1", roomId: "R1", payload: { targetUserId: "u2", reason: "afk" } },
    { command: "DELETE_ROOM", userId: "u1", roomId: "R1", payload: {} },
  ];

  for (const cmd of commandsToTest) {
    const res = await executeCommand(fakeHandler, cmd, { machineId: "m1" });
    assert.deepEqual(res, {
      ok: true,
      data: { command: cmd.command, executed: true },
    });
  }

  assert.equal(executed.length, 4);
  assert.equal(executed[0].command, "CREATE_ROOM");
  assert.equal(executed[1].command, "LEAVE_ROOM");
  assert.deepEqual(executed[1].payload, {});
  assert.equal(executed[2].command, "KICK_PLAYER");
  assert.equal(executed[3].command, "DELETE_ROOM");
});

test("executeCommand catches errors and formats failure response with error code", async () => {
  const failingHandler = {
    run: async ({ command }) => {
      if (command === "NOT_FOUND") {
        throw new AppError(Errors.ROOM_NOT_FOUND, { roomId: "R9" });
      }
      if (command === "INVALID") {
        throw new AppError(Errors.INVALID_ACTION, { reason: "illegal move" });
      }
      throw new Error("unexpected explode");
    },
  };

  const resNotFound = await executeCommand(failingHandler, { command: "NOT_FOUND", userId: "u1" });
  assert.equal(resNotFound.ok, false);
  assert.equal(resNotFound.code, "E2001");
  assert.equal(resNotFound.error.code, "E2001");

  const resInvalid = await executeCommand(failingHandler, { command: "INVALID", userId: "u1" });
  assert.equal(resInvalid.ok, false);
  assert.equal(resInvalid.code, "E3007");
  assert.equal(resInvalid.error.code, "E3007");
  assert.equal(resInvalid.error.reason, "illegal move");

  const resGeneric = await executeCommand(failingHandler, { command: "BOOM", userId: "u1" });
  assert.equal(resGeneric.ok, false);
  assert.equal(resGeneric.code, Errors.COMMAND_FAILED.code);
});

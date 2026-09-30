// CLIENT_SUSPENDED / CLIENT_RESUMED: the shell's page went to the background and came back.
// ReconnectionManager with fakes and mocked timers.
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { imp } from "../helpers/paths.mjs";

const { ReconnectionManager } = await imp("apps/game-server/src/session/ReconnectionManager.js");
const { WS_COMMANDS } = await imp("apps/game-server/src/socket/messageHandlers/wsCommands.js");
const { CommandSchemas } = await imp("packages/shared/schema.js");

const SOFT_GHOST_MS = 9000;

function setup() {
  const statuses = [];
  const broadcasts = [];
  const workerStatus = [];
  const room = { roomId: "R1", players: [{ playerId: "alice" }, { playerId: "bob" }] };
  const manager = new ReconnectionManager({
    roomManager: { setPlayerStatus: async (roomId, userId, status) => (statuses.push(status), room) },
    connectionRegistry: { delSocketConnection: () => {}, getSocketConnection: () => null },
    dispatcher: { broadcast: (ids, type) => broadcasts.push({ ids, type }) },
    workerRouter: { playerStatus: async (_room, userId, status) => workerStatus.push(status) },
    tokenRepo: {},
    timings: { SOFT_GHOST_MS, HARD_GHOST_MS: 30000 },
  });
  const ws = { roomId: "R1", userId: "alice", readyState: 1, pings: 0, terminated: false, ping() { this.pings++; }, terminate() { this.terminated = true; } };
  return { manager, ws, statuses, broadcasts, workerStatus };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test("the commands are allowed in every phase and have (empty) schemas", () => {
  for (const type of ["CLIENT_SUSPENDED", "CLIENT_RESUMED"]) {
    assert.deepEqual(WS_COMMANDS[type].phases, ["waiting", "PLAYING", "ENDED"]);
    assert.ok(CommandSchemas[type].safeParse({}).success);
  }
});

test("suspended then resumed in time: soft ghost without probing, nobody is told", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const t = setup();
    await t.manager.onSuspended(t.ws);
    assert.deepEqual(t.statuses, ["soft_ghost"]);
    assert.equal(t.ws.pings, 0, "no probing: a background tab would answer");
    await t.manager.onPong(t.ws); // the browser answering a heartbeat must not end it
    assert.deepEqual(t.statuses, ["soft_ghost"]);

    mock.timers.tick(SOFT_GHOST_MS - 1);
    await t.manager.onResumed(t.ws);
    assert.deepEqual(t.statuses, ["soft_ghost", "connected"]);
    mock.timers.tick(10_000);
    await flush();
    assert.deepEqual(t.broadcasts, [], "never became a hard ghost");
  } finally {
    mock.timers.reset();
  }
});

test("suspended too long: hard ghost, the suspended socket is dropped, others and the game are told", async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  try {
    const t = setup();
    await t.manager.onSuspended(t.ws);
    mock.timers.tick(SOFT_GHOST_MS);
    await flush();
    assert.equal(t.ws.terminated, true);
    assert.deepEqual(t.broadcasts, [{ ids: ["bob"], type: "PLAYER_CONNECTION_LOST" }]);
    assert.deepEqual(t.workerStatus, ["hard_ghost"]);

    await t.manager.onResumed(t.ws); // too late: the client reconnects with its token instead
    assert.equal(t.statuses.at(-1), "hard_ghost");
  } finally {
    mock.timers.reset();
  }
});

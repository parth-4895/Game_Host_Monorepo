import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { manifestSchema, validateSubmissionManifest } from "game-plugin-sdk/manifest";
import { InvalidActionError } from "game-plugin-sdk/errors";
import ConnectFourPlugin, { actionSchema, COLS, ROWS } from "../server/index.js";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

function deepFreeze(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const val of Object.values(obj)) deepFreeze(val);
  }
  return obj;
}

test("manifest satisfies manifestSchema and validateSubmissionManifest", async () => {
  const raw = JSON.parse(await fs.readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const parsed = manifestSchema.parse(raw);
  assert.equal(parsed.executionModel, "sync_state");
  const validated = validateSubmissionManifest(raw, {
    gameId: raw.gameId,
    publicName: raw.publicName,
  });
  assert.equal(validated.version, "1.0.0");
});

test("actionSchema validates legal column drops and resignations and rejects bad payloads", () => {
  assert.equal(actionSchema.safeParse({ col: 0 }).success, true);
  assert.equal(actionSchema.safeParse({ col: 6 }).success, true);
  assert.equal(actionSchema.safeParse({ resign: true }).success, true);
  assert.equal(actionSchema.safeParse({ col: -1 }).success, false);
  assert.equal(actionSchema.safeParse({ col: 7 }).success, false);
  assert.equal(actionSchema.safeParse({ col: 1.5 }).success, false);
  assert.equal(actionSchema.safeParse({ col: 0, extra: true }).success, false);
  assert.equal(actionSchema.safeParse({ resign: false }).success, false);
});

test("vertical win and strict input immutability", () => {
  const plugin = new ConnectFourPlugin();
  assert.equal(plugin.getExecutionModel(), "sync_state");

  let state = deepFreeze(plugin.getInitialState([P1, P2], {}));
  assert.equal(plugin.getCurrentTurn(state), P1);
  assert.deepEqual(plugin.checkWinCondition(state), { ended: false });
  assert.equal(plugin.getLegalActions(state, P1).length, COLS);
  assert.deepEqual(plugin.getLegalActions(state, P2), []);

  const moves = [
    [P1, 0], [P2, 1],
    [P1, 0], [P2, 1],
    [P1, 0], [P2, 1],
    [P1, 0],
  ];

  for (let i = 0; i < moves.length; i++) {
    const [player, col] = moves[i];
    const { newState, events } = plugin.applyAction(state, { actionId: `m${i}`, payload: { col } }, player);
    assert.equal(events[0].type, "DISC_DROPPED");
    state = deepFreeze(newState);
  }

  const win = plugin.checkWinCondition(state);
  assert.equal(win.ended, true);
  assert.equal(win.result.winnerId, P1);
  assert.equal(win.result.reason, "connect_four");
  assert.equal(plugin.getCurrentTurn(state), null);
  assert.deepEqual(plugin.getLegalActions(state, P1), []);
  assert.deepEqual(plugin.getLegalActions(state, P2), []);
});

test("diagonal win detection", () => {
  const plugin = new ConnectFourPlugin();
  let state = plugin.getInitialState([P1, P2], {});
  // Build a diagonal for P1 at (5,0), (4,1), (3,2), (2,3)
  const moves = [
    [P1, 0], [P2, 1],
    [P1, 1], [P2, 2],
    [P1, 3], [P2, 2],
    [P1, 2], [P2, 3],
    [P1, 6], [P2, 3],
    [P1, 3],
  ];
  for (let i = 0; i < moves.length; i++) {
    const [player, col] = moves[i];
    state = plugin.applyAction(state, { actionId: `d${i}`, payload: { col } }, player).newState;
  }
  const win = plugin.checkWinCondition(state);
  assert.equal(win.ended, true);
  assert.equal(win.result.winnerId, P1);
  assert.equal(win.result.reason, "connect_four");
  assert.equal(plugin.getPlayerView(state, P1).winningCells.length, 4);
});

test("refuses out-of-turn, full column, and non-participant actions with InvalidActionError", () => {
  const plugin = new ConnectFourPlugin();
  let state = plugin.getInitialState([P1, P2], {});

  assert.throws(
    () => plugin.applyAction(state, { actionId: "bad-turn", payload: { col: 0 } }, P2),
    InvalidActionError,
  );
  assert.throws(
    () => plugin.applyAction(state, { actionId: "stranger", payload: { col: 0 } }, "33333333-3333-4333-8333-333333333333"),
    InvalidActionError,
  );

  // Fill column 0 alternating players (6 discs total, no 4-in-a-row)
  for (let i = 0; i < ROWS; i++) {
    const player = i % 2 === 0 ? P1 : P2;
    state = plugin.applyAction(state, { actionId: `fill-${i}`, payload: { col: 0 } }, player).newState;
  }

  assert.throws(
    () => plugin.applyAction(state, { actionId: "overflow", payload: { col: 0 } }, P1),
    InvalidActionError,
  );
  assert.equal(plugin.getLegalActions(state, P1).some((a) => a.col === 0), false);
});

test("resignation and player leave forfeit end the match cleanly", () => {
  const plugin = new ConnectFourPlugin();
  const initial = plugin.getInitialState([P1, P2], {});

  const resigned = plugin.applyAction(initial, { actionId: "r1", payload: { resign: true } }, P1).newState;
  assert.deepEqual(plugin.checkWinCondition(resigned), {
    ended: true,
    result: { winnerId: P2, reason: "resignation", scores: { [P2]: 1, [P1]: 0 } },
  });

  const forfeited = plugin.onPlayerConnectionChange(initial, P2, "left").newState;
  assert.deepEqual(plugin.checkWinCondition(forfeited), {
    ended: true,
    result: { winnerId: P1, reason: "forfeit", scores: { [P1]: 1, [P2]: 0 } },
  });
  assert.equal(plugin.onPlayerConnectionChange(initial, P2, "hard_ghost"), null);
});

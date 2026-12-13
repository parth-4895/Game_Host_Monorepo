import { fileURLToPath } from "node:url";
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from '../src/gameCatalogScripts/buildCatalog.js';
import { CatalogUtils } from '../src/gameCatalogScripts/catalogUtils.js';
import { GameLoader } from '../src/plugins/GameLoader.js';
import { PluginValidator } from '../src/plugins/PluginValidator.js';
import { AsyncMoveProcessor } from '../src/async/AsyncMoveProcessor.js';
import { AsyncCommandHandler } from '../src/async/AsyncCommandHandler.js';
import { nextTurn, applyResign } from '../src/async/asyncRules.js';

const ASYNC_TTT = '70cb0da0-29c6-462b-bec0-2f9a67703afc';
const REALTIME_TTT = 'a81557c4-a456-447e-902f-a417a7a34242';
const X = 'user-x';
const O = 'user-o';

const fixtureDir=fileURLToPath(new URL("../games",import.meta.url));
const loader = new GameLoader(new CatalogUtils(buildCatalog(fixtureDir)), fixtureDir, new PluginValidator());
const processor = new AsyncMoveProcessor({ gameLoader: loader });
const handler = new AsyncCommandHandler({ processor });

// the match as the api stores it, after ASYNC_CREATE_MATCH
async function newMatch() {
  const created = await processor.createMatch({ userId: X, gameId: ASYNC_TTT, playerIds: [X, O] });
  return {
    matchId: 'M1', gameId: ASYNC_TTT, gameVersion: created.gameVersion, status: 'active',
    playerIds: [X, O], resignedIds: [], winnerIds: [], currentTurnUserId: created.currentTurnUserId,
    state: created.state, version: 0, moveCount: 0,
  };
}
// what the api does with an answer: write the fields back
const play = async (match, userId, cell) => {
  const r = await processor.applyMove({ userId, match, move: { cell }, expectedVersion: match.version });
  return { ...match, ...r.fields, _r: r };
};

test('platform rules: seat order skips resigned players; the last one standing wins', () => {
  assert.equal(nextTurn(['a', 'b', 'c'], ['b'], 'a'), 'c');
  const m = { playerIds: ['a', 'b'], resignedIds: [], winnerIds: [], currentTurnUserId: 'a', state: {}, version: 3, moveCount: 3 };
  assert.deepEqual(applyResign(m, 'a'), {
    status: 'completed', resignedIds: ['a'], winnerIds: ['b'], currentTurnUserId: null, state: {}, version: 4, moveCount: 3,
  });
});

test('create: the game builds the initial state, pinned to its version; the creator moves first', async () => {
  const created = await processor.createMatch({ userId: X, gameId: ASYNC_TTT, playerIds: [X, O] });
  assert.equal(created.gameVersion, '1.0.0');
  assert.equal(created.currentTurnUserId, X);
  assert.deepEqual(created.state.board, Array(9).fill(null));
  assert.deepEqual(created.view, created.state);
});

test('create refuses realtime games and wrong player counts', async () => {
  await assert.rejects(processor.createMatch({ userId: X, gameId: REALTIME_TTT, playerIds: [X, O] }), { message: 'E6013' });
  await assert.rejects(processor.createMatch({ userId: X, gameId: ASYNC_TTT, playerIds: [X, O, 'c'] }), { message: 'E2013' });
});

test('moves: the server computes the state, passes the turn, and ends the match on a line', async () => {
  let m = await newMatch();
  m = await play(m, X, 0);
  assert.equal(m.version, 1);
  assert.equal(m.moveCount, 1);
  assert.equal(m.currentTurnUserId, O, 'the game says whose turn it is');
  assert.equal(m.state.board[0], 'X');
  assert.deepEqual(m._r.events, [{ type: 'MARK_PLACED', data: { cell: 0, mark: 'X', by: X } }]);

  for (const [who, cell] of [[O, 3], [X, 1], [O, 4]]) m = await play(m, who, cell);
  m = await play(m, X, 2);
  assert.equal(m.status, 'completed');
  assert.deepEqual(m.winnerIds, [X]);
  assert.equal(m.currentTurnUserId, null);
  assert.deepEqual(m._r.result, { winnerId: X, reason: 'line', scores: {} });
});

test('a full board without a line is a draw: completed, no winners', async () => {
  let m = await newMatch();
  for (const [who, cell] of [[X, 0], [O, 1], [X, 2], [O, 4], [X, 3], [O, 5], [X, 7], [O, 6], [X, 8]]) m = await play(m, who, cell);
  assert.equal(m.status, 'completed');
  assert.deepEqual(m.winnerIds, []);
});

test('refusals: stale version, not your turn, bad payload, illegal move (with the game\'s reason), not a player, over', async () => {
  const m = await newMatch();
  const moved = await play(m, X, 4);
  await assert.rejects(processor.applyMove({ userId: X, match: moved, move: { cell: 1 }, expectedVersion: 0 }), { message: 'E3012' });
  await assert.rejects(processor.applyMove({ userId: X, match: moved, move: { cell: 1 }, expectedVersion: 1 }), { message: 'E3013' });
  await assert.rejects(processor.applyMove({ userId: O, match: moved, move: { cell: 99 }, expectedVersion: 1 }), { message: 'E3006' });
  await assert.rejects(
    processor.applyMove({ userId: O, match: moved, move: { cell: 4 }, expectedVersion: 1 }),
    (err) => err.message === 'E3007' && err.details.reason === 'Cell is already taken',
  );
  await assert.rejects(processor.applyMove({ userId: 'mallory', match: moved, move: { cell: 1 }, expectedVersion: 1 }), { message: 'E3014' });
  await assert.rejects(processor.applyMove({ userId: O, match: { ...moved, status: 'completed' }, move: { cell: 1 }, expectedVersion: 1 }), { message: 'E3011' });
});

test('resign: the game turns it into a forfeit; resigning again changes nothing', async () => {
  const m = await newMatch();
  const r = await processor.resign({ userId: X, match: m });
  assert.equal(r.fields.status, 'completed');
  assert.deepEqual(r.fields.winnerIds, [O]);
  assert.deepEqual(r.fields.resignedIds, [X]);
  assert.equal(r.fields.version, 1);
  assert.equal(r.fields.state.forfeitedBy, X);
  assert.equal(r.result.reason, 'forfeit');

  const again = await processor.resign({ userId: X, match: { ...m, ...r.fields } });
  assert.equal(again.fields, null);
});

test('the command handler checks payloads before running them', async () => {
  const m = await newMatch();
  const view = await handler.run({ command: 'ASYNC_VIEW', userId: O, payload: { match: m } });
  assert.deepEqual(view.view.board, Array(9).fill(null));
  await assert.rejects(handler.run({ command: 'ASYNC_APPLY_MOVE', userId: X, payload: { match: m } }), { message: 'E5002' });
  await assert.rejects(handler.run({ command: 'CREATE_ROOM', userId: X, payload: {} }), { message: 'E5001' });
});

test('turn clock: nothing before turnTimeoutHours; after it the game\'s abandonmentAction (forfeit) for the player on turn', async () => {
  const m = { ...(await newMatch()), updatedAt: 0 };
  const hours = 72; // games/async-tic-tac-toe manifest
  const early = await processor.timeout({ match: m, now: hours * 3_600_000 - 1 });
  assert.equal(early.fields, null);
  assert.equal(early.action, null);
  assert.deepEqual(early.timeout, { turnTimeoutHours: 72, abandonmentAction: 'forfeit' });

  const due = await handler.run({ command: 'ASYNC_TIMEOUT', userId: 'system', payload: { match: m, now: hours * 3_600_000 } });
  assert.equal(due.action, 'forfeit');
  assert.equal(due.fields.status, 'completed');
  assert.deepEqual(due.fields.resignedIds, [X], 'X was on turn');
  assert.deepEqual(due.fields.winnerIds, [O]);

  const over = await processor.timeout({ match: { ...m, ...due.fields }, now: hours * 3_600_000 * 2 });
  assert.equal(over.fields, null, 'a finished match has no clock');
});

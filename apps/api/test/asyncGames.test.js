import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextTurn, applyMove, applyResign, toMatchCompletedEvent } from '../src/services/asyncMatchRules.js';
import { AsyncGameService } from '../src/services/AsyncGameService.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const MATCH_ID = '00000000-0000-4000-8000-0000000000ff';
const GAME_ID = '00000000-0000-4000-8000-000000000001';

const baseMatch = (over = {}) => ({
  matchId: MATCH_ID, gameId: GAME_ID, status: 'active',
  playerIds: [A, B, C], resignedIds: [], winnerIds: [],
  currentTurnUserId: A, state: { board: 0 }, version: 0, moveCount: 0,
  createdAt: 1000, updatedAt: 1000, completedAt: null,
  ...over,
});

// ── Pure rules ───────────────────────────────────────────────────────────────

test('nextTurn rotates in seat order and skips resigned players', () => {
  assert.equal(nextTurn([A, B, C], [], A), B);
  assert.equal(nextTurn([A, B, C], [], C), A);
  assert.equal(nextTurn([A, B, C], [B], A), C);
});

test('applyMove bumps version, passes the turn, stores the client state', () => {
  const next = applyMove(baseMatch(), A, { nextState: { board: 1 } });
  assert.equal(next.version, 1);
  assert.equal(next.moveCount, 1);
  assert.equal(next.currentTurnUserId, B);
  assert.deepEqual(next.state, { board: 1 });
});

test('applyMove keeps the old state when the client sends none', () => {
  assert.deepEqual(applyMove(baseMatch(), A, {}).state, { board: 0 });
});

test('resigning on your turn passes it on; the last player standing wins', () => {
  const afterA = applyResign(baseMatch(), A);
  assert.equal(afterA.status, 'active');
  assert.equal(afterA.currentTurnUserId, B);

  const afterB = applyResign(baseMatch({ ...afterA }), B);
  assert.equal(afterB.status, 'completed');
  assert.deepEqual(afterB.winnerIds, [C]);
  assert.equal(afterB.currentTurnUserId, null);
});

test('match.completed event marks winners 1st and everyone else 2nd', () => {
  const event = toMatchCompletedEvent(baseMatch({ status: 'completed', winnerIds: [C], completedAt: 5000 }));
  assert.equal(event.completedAt, 5000);
  assert.deepEqual(event.results.find((r) => r.userId === C), { userId: C, placement: 1, outcome: 'win' });
  assert.equal(event.results.find((r) => r.userId === A).outcome, 'loss');
});

// ── Service, with in-memory fakes ────────────────────────────────────────────

function makeService(match, { friends = [B, C] } = {}) {
  const queries = [];
  const client = { query: async (sql) => queries.push(sql), release: () => {} };
  const store = { match: structuredClone(match), moves: [] };
  const published = [];

  const service = new AsyncGameService({
    pool: { connect: async () => client },
    asyncGameRepo: {
      get: async () => structuredClone(store.match),
      getForUpdate: async () => structuredClone(store.match),
      create: async (m) => ({ ...baseMatch(), ...m, version: 0 }),
      appendMove: async (_id, move) => store.moves.push(move),
      update: async (_id, fields) => {
        store.match = { ...store.match, ...fields, completedAt: fields.status === 'completed' ? 9000 : null };
        return structuredClone(store.match);
      },
    },
    gameService: {
      getGameDetail: async () => ({ game_type: 'async', game_name: 'Chess', min_players: 2, max_players: 2 }),
    },
    friendService: { getFriendList: async () => friends },
    publisher: { publish: async (stream, event) => published.push({ stream, event }) },
  });
  return { service, store, queries, published };
}

test('submitMove applies an in-turn move at the current version', async () => {
  const { service, store, queries } = makeService(baseMatch());
  const result = await service.submitMove(A, MATCH_ID, { move: { x: 1 }, expectedVersion: 0, nextState: { board: 1 } });

  assert.equal(result.version, 1);
  assert.equal(result.currentTurnUserId, B);
  assert.deepEqual(store.moves, [{ seq: 1, userId: A, move: { x: 1 } }]);
  assert.deepEqual(queries, ['BEGIN', 'COMMIT']);
  assert.equal('completedAt' in result, false);
});

test('submitMove refuses stale versions, wrong turns and outsiders — and rolls back', async () => {
  const stale = makeService(baseMatch({ version: 3 }));
  await assert.rejects(
    stale.service.submitMove(A, MATCH_ID, { move: {}, expectedVersion: 2 }),
    { code: 'STALE_STATE' },
  );
  assert.deepEqual(stale.queries, ['BEGIN', 'ROLLBACK']);

  const { service } = makeService(baseMatch());
  await assert.rejects(service.submitMove(B, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'NOT_YOUR_TURN' });

  const outsider = '00000000-0000-4000-8000-0000000000ee';
  await assert.rejects(service.submitMove(outsider, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'MATCH_NOT_FOUND' });
  await assert.rejects(service.getMatch(outsider, MATCH_ID), { code: 'MATCH_NOT_FOUND' });
  await assert.rejects(service.getMatch(A, 'not-a-uuid'), { code: 'MATCH_NOT_FOUND' });
});

test('resign that ends a match publishes match.completed exactly once', async () => {
  const { service, published } = makeService(baseMatch({ playerIds: [A, B] }));

  const result = await service.resign(A, MATCH_ID);
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.winnerIds, [B]);
  assert.equal(published.length, 1);
  assert.equal(published[0].stream, 'match.completed');

  await service.resign(A, MATCH_ID); // repeat: no-op, no second event
  assert.equal(published.length, 1);
});

test('createMatch only allows friends and the game\'s player count', async () => {
  const { service } = makeService(baseMatch(), { friends: [B] });
  const created = await service.createMatch(A, { gameId: GAME_ID, opponentIds: [B] });
  assert.deepEqual(created.playerIds, [A, B]);
  assert.equal(created.currentTurnUserId, A);

  await assert.rejects(service.createMatch(A, { gameId: GAME_ID, opponentIds: [C] }), { code: 'NOT_FRIENDS' });
  await assert.rejects(service.createMatch(A, { gameId: GAME_ID, opponentIds: [B, C] }), { code: 'PLAYER_COUNT_INVALID' });
  await assert.rejects(service.createMatch(A, { gameId: GAME_ID, opponentIds: [A] }), { code: 'PLAYER_COUNT_INVALID' });
});

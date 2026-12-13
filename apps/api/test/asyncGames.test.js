import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncGameService } from '../src/services/AsyncGameService.js';
import { toMatchCompletedEvent } from '../src/services/asyncMatchEvents.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const MATCH_ID = '00000000-0000-4000-8000-0000000000ff';
const GAME_ID = '00000000-0000-4000-8000-000000000001';

const baseMatch = (over = {}) => ({
  matchId: MATCH_ID, gameId: GAME_ID, gameVersion: '1.0.0', status: 'active',
  playerIds: [A, B], resignedIds: [], winnerIds: [],
  currentTurnUserId: A, state: { board: 0, secret: 's' }, version: 0, moveCount: 0,
  createdAt: 1000, updatedAt: 1000, completedAt: null,
  ...over,
});

// ── match.completed ──────────────────────────────────────────────────────────

test('match.completed: winners 1st, everyone else 2nd', () => {
  const event = toMatchCompletedEvent(baseMatch({ playerIds: [A, B, C], status: 'completed', winnerIds: [C], completedAt: 5000 }));
  assert.equal(event.completedAt, 5000);
  assert.deepEqual(event.results.find((r) => r.userId === C), { userId: C, placement: 1, outcome: 'win' });
  assert.equal(event.results.find((r) => r.userId === A).outcome, 'loss');
});

test('match.completed: no winners is a draw, except for players who resigned', () => {
  const event = toMatchCompletedEvent(baseMatch({ playerIds: [A, B, C], resignedIds: [C], status: 'completed', winnerIds: [] }));
  assert.deepEqual(event.results.map((r) => [r.userId, r.outcome]), [[A, 'draw'], [B, 'draw'], [C, 'loss']]);
});

// ── Service, with an in-memory repo and a scripted game-server ──────────────

function makeService(match, { friends = [B, C], answer } = {}) {
  const queries = [];
  const client = { query: async (sql) => queries.push(sql), release: () => {} };
  const store = { match: structuredClone(match), moves: [], created: null, raceOnce: false };
  const published = [];
  const sent = [];

  const service = new AsyncGameService({
    pool: { connect: async () => client },
    asyncGameRepo: {
      get: async () => structuredClone(store.match),
      create: async (m) => (store.created = { ...baseMatch(), ...m, matchId: MATCH_ID, version: 0 }),
      appendMove: async (_id, move) => store.moves.push(move),
      updateIfVersion: async (_id, expectedVersion, fields) => {
        if (store.raceOnce) {
          // another request saved first
          store.raceOnce = false;
          store.match = { ...store.match, version: store.match.version + 1 };
        }
        if (store.match.version !== expectedVersion) return null;
        store.match = { ...store.match, ...fields, completedAt: fields.status === 'completed' ? 9000 : null };
        return structuredClone(store.match);
      },
    },
    gameService: {
      getGameDetail: async () => ({ game_type: 'async', game_name: 'Chess', min_players: 2, max_players: 2 }),
    },
    friendService: { getFriendList: async () => friends },
    publisher: { publish: async (stream, event) => published.push({ stream, event }) },
    gameCommands: {
      async send(cmd) {
        sent.push(cmd);
        const data = answer(cmd);
        return data?.error ? { status: 'done', ok: false, error: data.error } : data?.pending ? { status: 'pending' } : { status: 'done', ok: true, data };
      },
    },
  });
  return { service, store, queries, published, sent };
}

const moveAnswer = (fields) => () => ({ fields, events: [], result: null, view: { board: 1 } });
const after = (m, over) => ({
  status: 'active', resignedIds: m.resignedIds, winnerIds: m.winnerIds, currentTurnUserId: B,
  state: { board: 1, secret: 's' }, version: m.version + 1, moveCount: m.moveCount + 1, ...over,
});

test('submitMove: the game-server decides, the api saves at the version it decided from and logs the move', async () => {
  const m = baseMatch();
  const { service, store, queries, sent } = makeService(m, { answer: moveAnswer(after(m)) });
  const result = await service.submitMove(A, MATCH_ID, { move: { x: 1 }, expectedVersion: 0 });

  assert.equal(sent[0].command, 'ASYNC_APPLY_MOVE');
  assert.equal(sent[0].userId, A);
  assert.deepEqual(sent[0].payload.move, { x: 1 });
  assert.equal(sent[0].payload.expectedVersion, 0);
  assert.equal(sent[0].payload.match.gameVersion, '1.0.0');
  assert.equal('createdAt' in sent[0].payload.match, false);

  assert.equal(store.match.version, 1);
  assert.deepEqual(store.match.state, { board: 1, secret: 's' }, 'the full state is stored');
  assert.deepEqual(result.state, { board: 1 }, 'the player gets their view');
  assert.deepEqual(store.moves, [{ seq: 1, userId: A, move: { x: 1 } }]);
  assert.deepEqual(queries, ['BEGIN', 'COMMIT']);
  assert.equal('completedAt' in result, false);
  assert.equal('gameVersion' in result, false);
});

test('submitMove: a move saved by someone else meanwhile is STALE_STATE and rolled back', async () => {
  const m = baseMatch();
  const t = makeService(m, { answer: moveAnswer(after(m)) });
  t.store.raceOnce = true;
  await assert.rejects(t.service.submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'STALE_STATE' });
  assert.deepEqual(t.queries, ['BEGIN', 'ROLLBACK']);
  assert.deepEqual(t.store.moves, []);
});

test('game-server refusals come back as the SDK codes; the game\'s reason is the message', async () => {
  const refuse = (code, reason) => makeService(baseMatch(), { answer: () => ({ error: { code, ...(reason ? { reason } : {}) } }) }).service;
  await assert.rejects(refuse('E3012').submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'STALE_STATE' });
  await assert.rejects(refuse('E3013').submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'NOT_YOUR_TURN' });
  await assert.rejects(refuse('E3007', 'Cell is already taken').submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 }), {
    code: 'INVALID_MOVE', message: 'Cell is already taken',
  });
  await assert.rejects(refuse('E9001').submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'GAME_SERVER_ERROR' });

  const busy = makeService(baseMatch(), { answer: () => ({ pending: true }) });
  await assert.rejects(busy.service.submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'REQUEST_TIMEOUT' });
  assert.equal(busy.store.match.version, 0, 'nothing saved');
});

test('outsiders never reach the game-server', async () => {
  const t = makeService(baseMatch(), { answer: () => assert.fail('must not be sent') });
  const outsider = '00000000-0000-4000-8000-0000000000ee';
  await assert.rejects(t.service.submitMove(outsider, MATCH_ID, { move: {}, expectedVersion: 0 }), { code: 'MATCH_NOT_FOUND' });
  await assert.rejects(t.service.getMatch(outsider, MATCH_ID), { code: 'MATCH_NOT_FOUND' });
  await assert.rejects(t.service.getMatch(A, 'not-a-uuid'), { code: 'MATCH_NOT_FOUND' });
});

test('getMatch returns the state this player may see (ASYNC_VIEW)', async () => {
  const t = makeService(baseMatch(), { answer: (cmd) => ({ view: { board: 0, for: cmd.userId } }) });
  const result = await t.service.getMatch(B, MATCH_ID);
  assert.equal(t.sent[0].command, 'ASYNC_VIEW');
  assert.deepEqual(result.state, { board: 0, for: B });
});

test('a finishing move publishes match.completed once', async () => {
  const m = baseMatch();
  const t = makeService(m, { answer: moveAnswer(after(m, { status: 'completed', winnerIds: [A], currentTurnUserId: null })) });
  const result = await t.service.submitMove(A, MATCH_ID, { move: {}, expectedVersion: 0 });
  assert.equal(result.status, 'completed');
  assert.equal(t.published.length, 1);
  assert.equal(t.published[0].stream, 'match.completed');
  assert.deepEqual(t.published[0].event.results.find((r) => r.userId === A).outcome, 'win');
});

test('resign: saved and published; nothing to change means no event; a race is retried against the new version', async () => {
  const m = baseMatch();
  const resigned = { ...after(m, { status: 'completed', resignedIds: [A], winnerIds: [B], currentTurnUserId: null }), moveCount: 0 };
  const t = makeService(m, { answer: (cmd) => (cmd.payload.match.status === 'active' ? { fields: { ...resigned, version: cmd.payload.match.version + 1 }, view: {} } : { fields: null, view: {} }) });
  t.store.raceOnce = true;
  const result = await t.service.resign(A, MATCH_ID);
  assert.equal(result.status, 'completed');
  assert.equal(t.sent.length, 2, 'sent again after the race');
  assert.equal(t.published.length, 1);

  await t.service.resign(A, MATCH_ID); // already over: the game-server answers fields null
  assert.equal(t.published.length, 1);
});

test('createMatch: friends and player count are checked here, the game builds the match', async () => {
  const t = makeService(baseMatch(), {
    friends: [B],
    answer: () => ({ gameVersion: '2.0.0', state: { board: 'new' }, currentTurnUserId: A, view: { board: 'new' } }),
  });
  const created = await t.service.createMatch(A, { gameId: GAME_ID, opponentIds: [B], settings: { size: 3 } });
  assert.deepEqual(t.sent[0].payload, { gameId: GAME_ID, playerIds: [A, B], settings: { size: 3 } });
  assert.equal(t.store.created.gameVersion, '2.0.0');
  assert.deepEqual(created.playerIds, [A, B]);
  assert.deepEqual(created.state, { board: 'new' });

  await assert.rejects(t.service.createMatch(A, { gameId: GAME_ID, opponentIds: [C] }), { code: 'NOT_FRIENDS' });
  await assert.rejects(t.service.createMatch(A, { gameId: GAME_ID, opponentIds: [B, C] }), { code: 'PLAYER_COUNT_INVALID' });
  await assert.rejects(t.service.createMatch(A, { gameId: GAME_ID, opponentIds: [A] }), { code: 'PLAYER_COUNT_INVALID' });
});

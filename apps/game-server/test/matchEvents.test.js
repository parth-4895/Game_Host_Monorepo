import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MatchEventReporter, toMatchResults } from '../src/events/MatchEventReporter.js';
import { WorkerResultReceiver } from '../src/workers/WorkerResultReceiver.js';

const room = (statuses = { alice: 'connected', bob: 'connected' }) => ({
  roomId: 'ROOM01',
  gameId: 'game-1',
  gameStartedAt: 1_000,
  players: Object.entries(statuses).map(([playerId, connectionStatus]) => ({ playerId, connectionStatus })),
});

function makeReporter() {
  const events = [];
  const reporter = new MatchEventReporter({
    sessionStarted: async (e) => events.push({ kind: 'started', ...e }),
    sessionEnded: async (e) => events.push({ kind: 'ended', ...e }),
    matchCompleted: async (e) => events.push({ kind: 'match', ...e }),
  });
  return { reporter, events };
}

test('results: the winner is placement 1 / win, the rest 2 / loss; scores are carried', () => {
  assert.deepEqual(toMatchResults(['alice', 'bob'], { winnerId: 'bob', reason: 'line', scores: { alice: 3, bob: 5 } }), [
    { userId: 'alice', placement: 2, outcome: 'loss', score: 3 },
    { userId: 'bob', placement: 1, outcome: 'win', score: 5 },
  ]);
});

test('results: winnerId null is a draw for everyone', () => {
  assert.deepEqual(toMatchResults(['alice', 'bob'], { winnerId: null, reason: 'draw', scores: {} }), [
    { userId: 'alice', placement: 1, outcome: 'draw' },
    { userId: 'bob', placement: 1, outcome: 'draw' },
  ]);
});

test('match start publishes one multiplayer session_started per player', async () => {
  const { reporter, events } = makeReporter();
  await reporter.matchStarted(room());
  assert.deepEqual(events.map((e) => [e.kind, e.userId, e.sessionId, e.mode, e.at]), [
    ['started', 'alice', 'ROOM01:alice', 'multiplayer', 1_000],
    ['started', 'bob', 'ROOM01:bob', 'multiplayer', 1_000],
  ]);
});

test('match end publishes session_ended per player and match.completed; a player who left did not complete', async () => {
  const { reporter, events } = makeReporter();
  await reporter.matchEnded(room({ alice: 'connected', bob: 'left' }), 'forfeit', { winnerId: 'alice', reason: 'forfeit', scores: {} }, 61_000);

  const ended = events.filter((e) => e.kind === 'ended');
  assert.deepEqual(ended.map((e) => [e.userId, e.durationMs, e.completed]), [
    ['alice', 60_000, true],
    ['bob', 60_000, false],
  ]);

  const [match] = events.filter((e) => e.kind === 'match');
  assert.equal(match.matchId, 'ROOM01');
  assert.equal(match.gameId, 'game-1');
  assert.equal(match.startedAt, 1_000);
  assert.equal(match.completedAt, 61_000);
  assert.equal(match.wasAbandoned, false);
  assert.deepEqual(match.playerIds, ['alice', 'bob']);
  assert.deepEqual(match.results.map((r) => [r.userId, r.outcome]), [['alice', 'win'], ['bob', 'loss']]);
});

test('a server_error end is published as abandoned, with no results and no completed sessions', async () => {
  const { reporter, events } = makeReporter();
  await reporter.matchEnded(room(), 'server_error', null, 5_000);
  const [match] = events.filter((e) => e.kind === 'match');
  assert.equal(match.wasAbandoned, true);
  assert.deepEqual(match.results, []);
  assert.ok(events.filter((e) => e.kind === 'ended').every((e) => e.completed === false));
});

test('the worker MATCH_ENDED is broadcast to the players and reported', async () => {
  const handlers = {};
  const bus = { on: (kind, fn) => (handlers[kind] = fn) };
  const broadcasts = [];
  const dispatcher = { broadcast: (ids, type, data) => broadcasts.push({ ids, type, data }) };
  const ended = room();
  const roomManager = { endMatch: async () => ended };
  const reported = [];
  const matchEvents = { matchEnded: (...args) => reported.push(args) };

  new WorkerResultReceiver(bus, dispatcher, roomManager, null, matchEvents).register();
  await handlers.MATCH_ENDED({ roomId: 'ROOM01', payload: { reason: 'completed', result: { winnerId: 'bob' } } });

  assert.equal(broadcasts[0].type, 'MATCH_ENDED');
  assert.deepEqual(broadcasts[0].ids, ['alice', 'bob']);
  assert.equal(reported.length, 1);
  const [r, reason, result, endedAt] = reported[0];
  assert.equal(r, ended);
  assert.equal(reason, 'completed');
  assert.deepEqual(result, { winnerId: 'bob' });
  assert.equal(endedAt, broadcasts[0].data.endedAt);
});

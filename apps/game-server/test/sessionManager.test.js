import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager, validateScore } from '../src/singleplayer/SessionManager.js';

const GAME = { game_type: 'singleplayer', game_name: 'Runner', is_enabled: true, leaderboard_type: 'score' };

class FakeRedis {
  constructor() { this.kv = new Map(); }
  async set(key, value) { this.kv.set(key, value); return 'OK'; }
  async get(key) { return this.kv.get(key) ?? null; }
  async getdel(key) {
    const v = this.kv.get(key) ?? null;
    this.kv.delete(key);
    return v;
  }
}

function makeManager({ game = GAME } = {}) {
  let clock = 1_000_000;
  const events = [];
  const submissions = [];
  const manager = new SessionManager({
    redis: new FakeRedis(),
    gameRepo: { getGameDetail: async () => game },
    eventEmitter: {
      sessionStarted: async (e) => events.push({ type: 'started', ...e }),
      sessionEnded: async (e) => events.push({ type: 'ended', ...e }),
    },
    scoreSubmissionHandler: {
      submit: async (s) => {
        submissions.push(s);
        return { submissionId: 'sub-1', storedScore: s.value, improved: true };
      },
    },
    now: () => clock,
  });
  return { manager, events, submissions, advance: (ms) => (clock += ms) };
}

test('start → end measures duration on the server and submits the score', async () => {
  const { manager, events, submissions, advance } = makeManager();
  const { sessionId, startedAt } = await manager.start('u1', 'g1');
  assert.equal(startedAt, 1_000_000);

  advance(45_000);
  const result = await manager.end('u1', sessionId, { completed: true, score: 1200, metadata: { level: 3 } });

  assert.equal(result.durationMs, 45_000);
  assert.deepEqual(result.score, { submissionId: 'sub-1', storedScore: 1200, improved: true });
  assert.deepEqual(events.map((e) => e.type), ['started', 'ended']);
  assert.equal(events[1].durationMs, 45_000);
  assert.equal(submissions[0].sessionDurationMs, 45_000);
  assert.equal(submissions[0].leaderboardType, 'score');
});

test('a session ends once, only for its owner', async () => {
  const { manager } = makeManager();
  const { sessionId } = await manager.start('u1', 'g1');

  await assert.rejects(manager.end('u2', sessionId, { completed: true }), { code: 'SESSION_NOT_FOUND' });
  await manager.end('u1', sessionId, { completed: false });
  await assert.rejects(manager.end('u1', sessionId, { completed: true, score: 5 }), { code: 'SESSION_NOT_FOUND' });
});

test('an abandoned run (no score) submits nothing', async () => {
  const { manager, submissions } = makeManager();
  const { sessionId } = await manager.start('u1', 'g1');
  const result = await manager.end('u1', sessionId, { completed: false });
  assert.equal(result.score, null);
  assert.equal(submissions.length, 0);
});

test('a bad score is refused and the session stays open for a retry', async () => {
  const { manager } = makeManager({ game: { ...GAME, leaderboard_type: 'time' } });
  const { sessionId } = await manager.start('u1', 'g1');

  await assert.rejects(manager.end('u1', sessionId, { completed: true, score: -3 }), { code: 'INVALID_SCORE' });
  const retry = await manager.end('u1', sessionId, { completed: true, score: 42.5 });
  assert.equal(retry.score.storedScore, 42.5);
});

test('only enabled singleplayer games can start sessions', async () => {
  await assert.rejects(
    makeManager({ game: { ...GAME, game_type: 'async' } }).manager.start('u1', 'g1'),
    { code: 'GAME_TYPE_INVALID' },
  );
  await assert.rejects(
    makeManager({ game: { ...GAME, is_enabled: false } }).manager.start('u1', 'g1'),
    { code: 'GAME_NOT_FOUND' },
  );
});

test('validateScore rejects non-finite values and unsafe metadata', () => {
  assert.throws(() => validateScore('score', NaN), { code: 'INVALID_SCORE' });
  assert.throws(() => validateScore('score', 1, []), { code: 'INVALID_METADATA' });
  assert.throws(() => validateScore('score', 1, JSON.parse('{"__proto__": {}}')), { code: 'INVALID_METADATA' });
  assert.throws(() => validateScore('score', 1, { blob: 'x'.repeat(5000) }), { status: 413 });
  assert.doesNotThrow(() => validateScore('score', -10, { ok: true }));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamConsumer } from '@game-portal/data';
import { compareResults, pairs } from '../src/consumers/HeadToHeadConsumer.js';
import { pointsFor, PLATFORM_POINTS } from '../src/consumers/PlatformScoreConsumer.js';
import { TrendingConsumer } from '../src/consumers/TrendingConsumer.js';
import { TrendingScorer } from '../src/trending/TrendingScorer.js';
import { FakeRedisConn } from './fakes.js';

const fields = (event) => ['data', JSON.stringify(event)];

test('StreamConsumer acks on success, leaves pending on failure, dead-letters garbage', async () => {
  class Flaky extends StreamConsumer {
    async handle(event) {
      if (event.fail) throw new Error('nope');
    }
  }
  const c = new Flaky({ redis: null, stream: 's', group: 'g' });
  c.conn = new FakeRedisConn();
  c.logError = () => {};

  await c._process('1-0', fields({ ok: true }));
  await c._process('2-0', fields({ fail: true }));
  await c._process('3-0', ['data', '{not json']);

  assert.deepEqual(c.conn.acked, ['1-0', '3-0']); // 2-0 stays pending for retry
  assert.equal(c.conn.deadLetters.length, 1);
  assert.equal(c.conn.deadLetters[0].stream, 's.dead');
  assert.deepEqual(c.stats, { processed: 1, failed: 1, deadLettered: 1 });
});

test('TrendingConsumer increments global + regional buckets once per message', async () => {
  const c = new TrendingConsumer({ redis: null, trendingScorer: new TrendingScorer() });
  c.conn = new FakeRedisConn();
  const event = { type: 'session_started', gameId: 'g1', regionCode: 'IN', at: Date.UTC(2026, 8, 29) };

  await c.handle(event, '10-0');
  await c.handle(event, '10-0'); // redelivery

  const incrs = c.conn.applied.filter(([cmd]) => cmd === 'zincrby').map(([, key]) => key);
  assert.deepEqual(incrs, ['trending:d:2026-09-29', 'trending:IN:d:2026-09-29']);
});

test('TrendingConsumer ignores session_ended', async () => {
  const c = new TrendingConsumer({ redis: null, trendingScorer: new TrendingScorer() });
  c.conn = new FakeRedisConn();
  await c.handle({ type: 'session_ended', gameId: 'g1' }, '11-0');
  assert.equal(c.conn.applied.length, 0);
});

test('compareResults uses placement first, outcome as fallback', () => {
  assert.equal(compareResults({ placement: 1 }, { placement: 2 }), 1);
  assert.equal(compareResults({ placement: 3 }, { placement: 2 }), -1);
  assert.equal(compareResults({ placement: 2 }, { placement: 2 }), 0);
  assert.equal(compareResults({ outcome: 'loss' }, { outcome: 'win' }), -1);
  assert.equal(compareResults({ outcome: 'draw' }, { outcome: 'draw' }), 0);
});

test('pairs yields every unordered pair once', () => {
  assert.deepEqual(pairs(['a', 'b', 'c']), [['a', 'b'], ['a', 'c'], ['b', 'c']]);
  assert.deepEqual(pairs(['a']), []);
});

test('pointsFor adds outcome bonuses on top of participation', () => {
  assert.equal(pointsFor({ outcome: 'loss' }), PLATFORM_POINTS.participation);
  assert.equal(pointsFor({ outcome: 'win' }), PLATFORM_POINTS.participation + PLATFORM_POINTS.win);
  assert.equal(pointsFor({ outcome: 'draw' }), PLATFORM_POINTS.participation + PLATFORM_POINTS.draw);
});

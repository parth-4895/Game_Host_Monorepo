import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runOnceRedis, runOncePostgres } from '@game-portal/data';
import { FakeRedisConn, FakePool } from './fakes.js';

test('runOnceRedis applies once, then skips the duplicate', async () => {
  const conn = new FakeRedisConn();
  const write = (m) => m.zincrby('trending:d:x', 1, 'game-1');

  assert.equal(await runOnceRedis(conn, 'processed:g:1-0', write), true);
  assert.equal(await runOnceRedis(conn, 'processed:g:1-0', write), false);
  assert.equal(conn.applied.filter(([c]) => c === 'zincrby').length, 1);
});

test('runOnceRedis: a failed write leaves no marker, so the retry still applies', async () => {
  const conn = new FakeRedisConn();
  const write = (m) => m.hincrby('stats:g', 'totalSessions', 1);

  conn.failNextExec = true;
  await assert.rejects(runOnceRedis(conn, 'processed:g:2-0', write));
  assert.equal(await conn.exists('processed:g:2-0'), 0);

  assert.equal(await runOnceRedis(conn, 'processed:g:2-0', write), true);
  assert.equal(conn.applied.filter(([c]) => c === 'hincrby').length, 1);
});

test('runOnceRedis: a concurrent commit of the same message aborts ours', async () => {
  const conn = new FakeRedisConn();
  conn.beforeExec = () => conn.kv.set('processed:g:3-0', '1'); // another consumer wins the race

  assert.equal(await runOnceRedis(conn, 'processed:g:3-0', (m) => m.zincrby('k', 1, 'x')), false);
  assert.equal(conn.applied.length, 0);
});

test('runOncePostgres applies once and rolls back the ledger row on failure', async () => {
  const pool = new FakePool();
  let runs = 0;

  await assert.rejects(runOncePostgres(pool, 'g', '5-0', async () => { throw new Error('boom'); }));
  assert.equal(pool.processed.size, 0);

  const first = await runOncePostgres(pool, 'g', '5-0', async () => { runs++; return 'ok'; });
  const second = await runOncePostgres(pool, 'g', '5-0', async () => { runs++; });
  assert.deepEqual(first, { applied: true, result: 'ok' });
  assert.deepEqual(second, { applied: false });
  assert.equal(runs, 1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StreamCommandConsumer } from '../src/commands/StreamCommandConsumer.js';

// just enough of ioredis for claimAbandoned: XAUTOCLAIM pages, GET of saved results, the MULTI
function fakeRedis(pages, saved = {}) {
  const calls = { xautoclaim: [], acked: [], replies: [], results: {} };
  const redis = {
    calls,
    async xautoclaim(...args) {
      calls.xautoclaim.push(args);
      return pages.shift() ?? ['0-0', []];
    },
    async get(key) { return saved[key] ?? null; },
    async xack(stream, group, id) { calls.acked.push(id); },
    multi() {
      const m = {
        set(key, value) { calls.results[key] = JSON.parse(value); return m; },
        xadd(stream, ...rest) { calls.replies.push(stream); return m; },
        expire() { return m; },
        xack(stream, group, id) { calls.acked.push(id); return m; },
        async exec() { return []; },
      };
      return m;
    },
  };
  return redis;
}

const entry = (id, requestId, extra = {}) => [
  id,
  ['requestId', requestId, 'command', 'CREATE_ROOM', 'userId', 'u1', 'payload', '{}', 'replyTo', 'gs:replies:api-1', ...Object.entries(extra).flat()],
];

test('commands a stopped machine left pending on the shared stream are claimed, run once and acked', async () => {
  const redis = fakeRedis([['0-0', [entry('1-0', 'req-1'), entry('2-0', 'req-2')]]]);
  const ran = [];
  const consumer = new StreamCommandConsumer({
    redis,
    reader: {},
    machineId: 'm2',
    commandHandler: { run: async (cmd) => { ran.push(cmd.command); return { roomId: 'ROOM01' }; } },
    claimMinIdleMs: 30_000,
  });

  assert.equal(await consumer.claimAbandoned(), 2);
  const [stream, group, consumerName, minIdle, cursor] = redis.calls.xautoclaim[0];
  assert.deepEqual([stream, group, consumerName, minIdle, cursor], ['gs:commands', 'game-servers', 'm2', 30_000, '0-0']);
  assert.deepEqual(ran, ['CREATE_ROOM', 'CREATE_ROOM']);
  assert.deepEqual(redis.calls.acked, ['1-0', '2-0']);
  assert.equal(redis.calls.results['gs:result:req-1'].machineId, 'm2', 'the result says which machine ran it');
  assert.deepEqual(redis.calls.replies, ['gs:replies:api-1', 'gs:replies:api-1'], 'the waiting api still gets its reply');
});

test('a claimed command that already finished is answered from the saved result, not run again', async () => {
  const done = { status: 'done', ok: true, data: { roomId: 'ROOM01' } };
  const redis = fakeRedis([['0-0', [entry('1-0', 'req-1')]]], { 'gs:result:req-1': JSON.stringify(done) });
  let runs = 0;
  const consumer = new StreamCommandConsumer({
    redis, reader: {}, machineId: 'm2', commandHandler: { run: async () => { runs++; } },
  });
  await consumer.claimAbandoned();
  assert.equal(runs, 0);
  assert.deepEqual(redis.calls.acked, ['1-0']);
});

test('a claimed entry deleted from the stream (null fields) is only acked', async () => {
  const redis = fakeRedis([['0-0', [['1-0', null]]]]);
  const consumer = new StreamCommandConsumer({
    redis, reader: {}, machineId: 'm2', commandHandler: { run: async () => assert.fail('must not run') },
  });
  await consumer.claimAbandoned();
  assert.deepEqual(redis.calls.acked, ['1-0']);
});

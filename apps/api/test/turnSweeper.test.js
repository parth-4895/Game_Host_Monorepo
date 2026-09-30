import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncTurnSweeper } from '../src/services/AsyncTurnSweeper.js';

test('only the instance that gets the lock sweeps; the lock expires on its own', async () => {
  const keys = new Map();
  const redis = {
    async set(key, value, px, ms, nx) {
      assert.equal(px, 'PX');
      assert.equal(nx, 'NX');
      if (keys.has(key)) return null;
      keys.set(key, ms);
      return 'OK';
    },
  };
  let sweeps = 0;
  const service = { expireTurns: async () => ({ checked: 3, decided: sweeps++ }) };
  const a = new AsyncTurnSweeper({ redis, asyncGameService: service, lockMs: 1234, log: { info() {}, error() {} } });
  const b = new AsyncTurnSweeper({ redis, asyncGameService: service, log: { info() {}, error() {} } });

  assert.deepEqual(await a.sweepOnce(), { checked: 3, decided: 0 });
  assert.equal(await b.sweepOnce(), null, 'b waits for the lock');
  assert.equal(sweeps, 1);
  assert.equal([...keys.values()][0], 1234);
});

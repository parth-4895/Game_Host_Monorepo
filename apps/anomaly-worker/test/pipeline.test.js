import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StatisticalDetector } from '../src/detectors/StatisticalDetector.js';
import { VelocityDetector } from '../src/detectors/VelocityDetector.js';
import { BehaviorDetector } from '../src/detectors/BehaviorDetector.js';
import { AnomalyPipeline } from '../src/pipeline/AnomalyPipeline.js';
import { FlagManager } from '../src/pipeline/FlagManager.js';

const dist = { n: 500, mean: 1000, sd: 300, median: 950, mad: 150 };
const cache = (d = dist) => ({ get: async () => d });
const base = { submissionId: 's1', userId: 'u1', gameId: 'g1', leaderboardType: 'score', sessionId: 'sess', sessionDurationMs: 60_000 };

test('statistical: normal score passes, extreme score is high', async () => {
  const det = new StatisticalDetector({ distributionCache: cache() });
  assert.equal((await det.detect({ ...base, value: 1200 })).severity, 'none');
  // z = 0.6745 * (2000 - 950) / 150 ≈ 4.7 → medium
  assert.equal((await det.detect({ ...base, value: 2000 })).severity, 'medium');
  // z ≈ 11.9 → high
  assert.equal((await det.detect({ ...base, value: 3600 })).severity, 'high');
});

test('statistical: only the "better" direction counts; time boards invert', async () => {
  const det = new StatisticalDetector({ distributionCache: cache() });
  assert.equal((await det.detect({ ...base, value: 10 })).severity, 'none'); // terrible score
  const fastTime = await det.detect({ ...base, leaderboardType: 'time', value: 10 });
  assert.equal(fastTime.severity, 'medium'); // implausibly fast
});

test('statistical: abstains below the minimum sample size', async () => {
  const det = new StatisticalDetector({ distributionCache: cache({ ...dist, n: 5 }) });
  assert.equal((await det.detect({ ...base, value: 1e9 })).severity, 'none');
});

test('velocity: burst of submissions and huge personal jumps', async () => {
  const repo = (count, prev) => ({
    countSince: async () => count,
    getBestAccepted: async () => (prev == null ? null : { value: prev }),
  });
  const burst = await new VelocityDetector({ scoreSubmissionRepo: repo(8, null) }).detect({ ...base, value: 100 });
  assert.equal(burst.severity, 'medium');
  const flood = await new VelocityDetector({ scoreSubmissionRepo: repo(20, null) }).detect({ ...base, value: 100 });
  assert.equal(flood.severity, 'high');
  const jump = await new VelocityDetector({ scoreSubmissionRepo: repo(1, 100) }).detect({ ...base, value: 500 });
  assert.equal(jump.severity, 'medium');
  const normal = await new VelocityDetector({ scoreSubmissionRepo: repo(1, 100) }).detect({ ...base, value: 150 });
  assert.equal(normal.severity, 'none');
});

test('behavior: missing session or implausibly short session', async () => {
  const det = new BehaviorDetector();
  assert.equal((await det.detect({ ...base, sessionId: null })).severity, 'medium');
  assert.equal((await det.detect({ ...base, sessionDurationMs: 300 })).severity, 'medium');
  assert.equal((await det.detect(base)).severity, 'none');
});

test('pipeline: one medium is not enough, two mediums or one high flag', async () => {
  const fixed = (severity, name) => ({ detect: async () => ({ detector: name, severity, reason: name }) });

  const one = await new AnomalyPipeline({ detectors: [fixed('medium', 'a'), fixed('none', 'b')] }).evaluate(base);
  assert.equal(one.flagged, false);
  const two = await new AnomalyPipeline({ detectors: [fixed('medium', 'a'), fixed('medium', 'b')] }).evaluate(base);
  assert.equal(two.flagged, true);
  assert.deepEqual(two.reasons, ['a: a', 'b: b']);
  const high = await new AnomalyPipeline({ detectors: [fixed('high', 'a')] }).evaluate(base);
  assert.equal(high.flagged, true);
});

test('pipeline: a detector error propagates (message retried, not silently passed)', async () => {
  const broken = { detect: async () => { throw new Error('db down'); } };
  await assert.rejects(new AnomalyPipeline({ detectors: [broken] }).evaluate(base), /db down/);
});

test('FlagManager: flags, restores previous best, and resyncs the cache', async () => {
  const calls = [];
  const pool = {
    connect: async () => ({ query: async (sql) => calls.push(sql.trim()), release() {} }),
  };
  const flagManager = new FlagManager({
    pool,
    anomalyFlagRepo: { createFlag: async (f) => { calls.push(`flag:${f.submissionId}`); return 'flag-1'; } },
    scoreSubmissionRepo: {
      markFlagged: async (id) => calls.push(`markFlagged:${id}`),
      getBestAccepted: async () => ({ value: 1100, metadata: {}, submittedAt: new Date() }),
    },
    leaderboardRepo: {
      revertBestIfMatches: async (u, g, t, flagged, replacement) => {
        calls.push(`revert:${flagged}->${replacement.value}`);
        return { changed: true };
      },
      syncCacheEntry: async () => calls.push('sync'),
    },
  });

  const res = await flagManager.flag({ ...base, value: 9999 }, { reasons: ['x'], results: [] });
  assert.deepEqual(res, { flagId: 'flag-1', leaderboardChanged: true });
  assert.deepEqual(calls, ['BEGIN', 'flag:s1', 'markFlagged:s1', 'revert:9999->1100', 'COMMIT', 'sync']);
});

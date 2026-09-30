// apps/api/src/services/AsyncTurnSweeper.js
// Runs AsyncGameService.expireTurns every few minutes. With several api instances only one
// sweeps at a time (a redis lock that expires on its own if that instance dies mid-sweep).

const LOCK_KEY = 'async:turn-sweep:lock';

export class AsyncTurnSweeper {
  constructor({ redis, asyncGameService, intervalMs = 5 * 60 * 1000, lockMs = 4 * 60 * 1000, log = console }) {
    this.redis = redis;
    this.asyncGameService = asyncGameService;
    this.intervalMs = intervalMs;
    this.lockMs = lockMs;
    this.log = log;
    this.timer = null;
  }

  start() {
    this.timer = setInterval(() => this.sweepOnce().catch((err) => this.log.error('[turn-sweep] failed:', err.message)), this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  /** → null when another instance holds the lock, else expireTurns' counts */
  async sweepOnce() {
    const got = await this.redis.set(LOCK_KEY, String(process.pid), 'PX', this.lockMs, 'NX');
    if (got !== 'OK') return null;
    const counts = await this.asyncGameService.expireTurns();
    if (counts.decided) this.log.info?.(`[turn-sweep] ${counts.decided} match(es) decided by the turn clock`);
    return counts;
  }
}

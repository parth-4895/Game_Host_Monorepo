import { applyQualifyingSession, resolveExpiry, DEFAULT_STREAK_RULES } from './streakRules.js';
import { STREAK_EXPIRY_JOB, streakExpiryJobId } from '../jobs/StreakExpiryJob.js';

export class StreakService {
  constructor({ pool, streakRepo, queue, rules = DEFAULT_STREAK_RULES }) {
    this.pool = pool;
    this.streakRepo = streakRepo;
    this.queue = queue;
    this.rules = rules;
  }

  /**
   * Runs inside the consumer's idempotency transaction (`client`).
   * @returns {{ previousExpiresAt: Date|null, expiresAt: Date|null }}
   */
  async recordQualifyingSession(userId, gameId, at, client) {
    const current = await this.streakRepo.getForUpdate(userId, gameId, client);
    const next = applyQualifyingSession(current, at, this.rules);
    await this.streakRepo.upsert(userId, gameId, next, client);
    return { previousExpiresAt: current?.expiresAt ?? null, expiresAt: next.expiresAt };
  }

  /**
   * Make sure a delayed expiry job exists for the streak's current expiresAt.
   * Safe to call any number of times (the job id is derived from expiresAt),
   * which is why the consumer calls it even for duplicate messages: if the
   * process died between the DB commit and scheduling, the retry fixes it.
   */
  async scheduleExpiry(userId, gameId) {
    const streak = await this.streakRepo.get(userId, gameId);
    if (!streak || streak.currentLength === 0 || !streak.expiresAt) return;

    const expiresAt = new Date(streak.expiresAt);
    await this.queue.add(
      STREAK_EXPIRY_JOB,
      { userId, gameId, expiresAt: expiresAt.toISOString() },
      {
        jobId: streakExpiryJobId(userId, gameId, expiresAt),
        delay: Math.max(0, expiresAt.getTime() - Date.now()),
      },
    );
  }

  /** Best-effort tidy-up; a job we fail to remove just no-ops when it fires. */
  async cancelExpiry(userId, gameId, expiresAt) {
    if (!expiresAt) return;
    try {
      await this.queue.remove(streakExpiryJobId(userId, gameId, expiresAt));
    } catch {
      // job is running right now or already gone — either way it's harmless
    }
  }

  async handleExpiry({ userId, gameId, expiresAt }) {
    const client = await this.pool.connect();
    let outcome;
    try {
      await client.query('BEGIN');
      const streak = await this.streakRepo.getForUpdate(userId, gameId, client);

      // Extended (or already broken) since this job was scheduled.
      if (!streak?.expiresAt || new Date(streak.expiresAt).getTime() !== new Date(expiresAt).getTime()) {
        await client.query('ROLLBACK');
        return { outcome: 'stale' };
      }

      const result = resolveExpiry(streak, new Date(), this.rules);
      await this.streakRepo.upsert(userId, gameId, result.streak, client);
      await client.query('COMMIT');
      outcome = result.broke ? 'broken' : result.graceTokensUsed > 0 ? 'grace_used' : 'unchanged';
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // A grace token moved the deadline forward — schedule the next check.
    if (outcome === 'grace_used') await this.scheduleExpiry(userId, gameId);
    return { outcome };
  }

  async refillGraceTokens() {
    return this.streakRepo.refillGraceTokens(this.rules.maxGraceTokens);
  }
}

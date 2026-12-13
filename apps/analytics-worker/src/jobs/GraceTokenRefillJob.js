// Repeating job: once a week, top every streak's grace tokens back up to the
// maximum. Not triggered by any event.

export const GRACE_TOKEN_REFILL_JOB = 'grace-token-refill';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Idempotent: upsertJobScheduler replaces the schedule if it already exists. */
export async function scheduleGraceTokenRefill(queue) {
  await queue.upsertJobScheduler(GRACE_TOKEN_REFILL_JOB, { every: WEEK_MS }, { name: GRACE_TOKEN_REFILL_JOB });
}

export function graceTokenRefillHandler({ streakService }) {
  return async () => {
    const refilled = await streakService.refillGraceTokens();
    console.log(`[${GRACE_TOKEN_REFILL_JOB}] refilled ${refilled} streak(s)`);
    return { refilled };
  };
}

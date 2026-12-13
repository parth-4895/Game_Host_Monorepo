// Repeating job: delete old processed_events rows so the idempotency ledger
// used by the Postgres-writing consumers doesn't grow forever.

import { pruneProcessedEvents } from '@game-portal/data';

export const PROCESSED_EVENTS_CLEANUP_JOB = 'processed-events-cleanup';
const DAY_MS = 24 * 60 * 60 * 1000;

export async function scheduleProcessedEventsCleanup(queue) {
  await queue.upsertJobScheduler(PROCESSED_EVENTS_CLEANUP_JOB, { every: DAY_MS }, { name: PROCESSED_EVENTS_CLEANUP_JOB });
}

export function processedEventsCleanupHandler({ pool }) {
  return async () => {
    const deleted = await pruneProcessedEvents(pool, 7 * DAY_MS);
    console.log(`[${PROCESSED_EVENTS_CLEANUP_JOB}] deleted ${deleted} row(s)`);
    return { deleted };
  };
}

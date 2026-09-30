// One BullMQ queue for every scheduled analytics job; the Worker dispatches
// on job.name. These are NOT stream consumers: nothing is read from a stream,
// each job is a single scheduled invocation (delayed one-shot or repeating).

import { Queue, Worker } from 'bullmq';

export const ANALYTICS_QUEUE = 'analytics-jobs';

export function createAnalyticsQueue(connection) {
  return new Queue(ANALYTICS_QUEUE, {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: true,
      removeOnFail: 500,
    },
  });
}

/**
 * @param {Record<string, (job: import('bullmq').Job) => Promise<unknown>>} handlers
 *        keyed by job name
 */
export function createAnalyticsWorker(connection, handlers) {
  const worker = new Worker(
    ANALYTICS_QUEUE,
    async (job) => {
      const handler = handlers[job.name];
      if (!handler) throw new Error(`No handler for job "${job.name}"`);
      return handler(job);
    },
    { connection, concurrency: 5 },
  );

  worker.on('failed', (job, err) => {
    console.error(`[${ANALYTICS_QUEUE}] ${job?.name} ${job?.id} failed (attempt ${job?.attemptsMade}):`, err.message);
  });
  worker.on('error', (err) => {
    console.error(`[${ANALYTICS_QUEUE}] worker error:`, err.message);
  });

  return worker;
}

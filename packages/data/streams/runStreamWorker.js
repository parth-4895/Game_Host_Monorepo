// packages/data/streams/runStreamWorker.js
//
// Process lifecycle shared by analytics-worker and anomaly-worker:
// start every consumer, watch consumer lag, shut down cleanly on SIGINT/SIGTERM
// (finish the in-flight message, close BullMQ, close connections).

const LAG_WARN_SECONDS = 10;

/**
 * @param {string} name  used as the log prefix
 * @param {() => Promise<{ consumers: import('./StreamConsumer.js').StreamConsumer[],
 *   pool?, redis?, bullConnection?, queue?, worker? }>} init
 */
export async function runStreamWorker(name, init, { lagCheckIntervalMs = 30_000 } = {}) {
  let deps;
  try {
    deps = await init();
    for (const consumer of deps.consumers) await consumer.start();
  } catch (err) {
    console.error(`[${name}] failed to start:`, err);
    process.exit(1);
  }
  console.log(`[${name}] running ${deps.consumers.length} consumer(s)`);

  // Quiet when healthy; only speaks up when a group falls behind or parks
  // messages in a dead-letter stream.
  const lastDead = new Map();
  const lagTimer = setInterval(async () => {
    for (const consumer of deps.consumers) {
      try {
        const lag = await consumer.getLag();
        if (!lag) continue;
        const newDead = lag.deadLettered - (lastDead.get(consumer.group) ?? 0);
        lastDead.set(consumer.group, lag.deadLettered);
        if (lag.lagSeconds > LAG_WARN_SECONDS || newDead > 0) {
          console.warn(`[${name}] consumer unhealthy`, JSON.stringify(lag));
        }
      } catch (err) {
        console.error(`[${name}] lag check failed for ${consumer.group}:`, err.message);
      }
    }
  }, lagCheckIntervalMs);
  lagTimer.unref();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[${name}] ${signal} received, shutting down`);
    clearInterval(lagTimer);

    try {
      await Promise.all(deps.consumers.map((c) => c.stop()));
      await deps.worker?.close();
      await deps.queue?.close();
      await deps.pool?.end();
      await deps.redis?.quit();
      await deps.bullConnection?.quit();
    } catch (err) {
      console.error(`[${name}] error during shutdown:`, err);
      process.exit(1);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return deps;
}

// packages/data/streams/idempotency.js
//
// Consumer groups give at-least-once delivery, so any consumer whose write is
// an increment must guard against processing the same stream entry twice.
//
// The guard and the write MUST commit together. Marking a message as
// processed *before* doing the work (SET NX, then write) loses the event if
// the write fails: the retry sees the marker and skips it forever. Both
// helpers below commit the marker in the same atomic unit as the writes.

const DEFAULT_REDIS_TTL_SEC = 3 * 24 * 60 * 60;

/**
 * Redis variant: WATCH the dedupe key, then MULTI [writes..., SET key].
 * If another consumer commits the same message between our WATCH and EXEC,
 * EXEC returns null and nothing is applied.
 *
 * `conn` must be a connection nobody else is issuing commands on while this
 * runs — WATCH is per-connection. StreamConsumer gives each consumer its own
 * duplicated connection and processes one message at a time, which satisfies
 * that.
 *
 * @param {import('ioredis').Redis} conn
 * @param {string} dedupeKey
 * @param {(multi: import('ioredis').ChainableCommander) => void|Promise<void>} queueWrites
 *        queue commands on `multi`; do not exec it
 * @returns {Promise<boolean>} true if the writes were applied, false if duplicate
 */
export async function runOnceRedis(conn, dedupeKey, queueWrites, ttlSec = DEFAULT_REDIS_TTL_SEC) {
  await conn.watch(dedupeKey);
  try {
    if (await conn.exists(dedupeKey)) {
      await conn.unwatch();
      return false;
    }

    const multi = conn.multi();
    await queueWrites(multi);
    multi.set(dedupeKey, '1', 'EX', ttlSec);

    const results = await multi.exec();
    if (results === null) return false; // WATCH tripped: someone else did it

    for (const [err] of results) {
      if (err) throw err;
    }
    return true;
  } catch (err) {
    await conn.unwatch().catch(() => {});
    throw err;
  }
}

/**
 * Postgres variant: insert (group, messageId) into processed_events inside
 * the same transaction as the writes. A concurrent duplicate blocks on the
 * primary key until the first transaction finishes, then conflicts and skips.
 *
 * @param {import('pg').Pool} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} work
 * @returns {Promise<{ applied: boolean, result?: T }>}
 * @template T
 */
export async function runOncePostgres(pool, consumerGroup, messageId, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rowCount } = await client.query(
      `INSERT INTO processed_events (consumer_group, message_id)
       VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [consumerGroup, messageId],
    );
    if (rowCount === 0) {
      await client.query('ROLLBACK');
      return { applied: false };
    }

    const result = await work(client);
    await client.query('COMMIT');
    return { applied: true, result };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * processed_events rows only matter inside the redelivery window (pending
 * messages are dead-lettered after a handful of retries, i.e. minutes), so
 * anything older than a few days can go. → number of rows deleted
 */
export async function pruneProcessedEvents(pool, olderThanMs = 7 * 24 * 60 * 60 * 1000) {
  const { rowCount } = await pool.query(
    `DELETE FROM processed_events WHERE processed_at < now() - ($1::double precision * interval '1 millisecond')`,
    [olderThanMs],
  );
  return rowCount;
}

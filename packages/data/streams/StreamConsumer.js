// packages/data/streams/StreamConsumer.js
//
// Base class for every Redis Streams consumer (analytics-worker and
// anomaly-worker). Subclasses implement `handle(event, messageId)`.
//
// Lifecycle of one message:
//   XREADGROUP ... '>'        → delivered to exactly one consumer in the group
//   handle() resolves         → XACK (done)
//   handle() throws           → left pending; retried later by _reclaimStale
//   pending & idle too long   → XCLAIM'd by whichever consumer notices first
//   delivered maxDeliveries×  → copied to `<stream>.dead`, then XACK'd
//
// Redis has no visibility timeout: a pending message only moves if some
// consumer explicitly claims it, which is what _reclaimStale does.
//
// Requires Redis >= 6.2 (XPENDING ... IDLE).
//
// Each consumer gets its own duplicated connection because
//   1. XREADGROUP BLOCK stalls the connection it runs on, and
//   2. runOnceRedis relies on WATCH, which is per-connection.
// Messages are processed strictly one at a time on that connection.

import os from 'node:os';
import { deadLetterStream } from './StreamNames.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Millisecond part of a stream id ('1727600000000-3' → 1727600000000). */
function idMs(id) {
  return Number(String(id).split('-')[0]);
}

/** ioredis returns XINFO replies as flat [k1, v1, k2, v2, ...] arrays. */
function pairsToObject(arr) {
  const obj = {};
  for (let i = 0; i < arr.length; i += 2) obj[arr[i]] = arr[i + 1];
  return obj;
}

export class StreamConsumer {
  /**
   * @param {object} opts
   * @param {import('ioredis').Redis} opts.redis  shared client; duplicated internally
   * @param {string} opts.stream
   * @param {string} opts.group          one group per consumer class, so every
   *                                     class sees every message
   * @param {string} [opts.consumerName] unique per process
   * @param {string} [opts.startId]      where a NEW group starts: '0' replays the
   *                                     whole (trimmed) stream, '$' = new only
   */
  constructor({
    redis,
    stream,
    group,
    consumerName = `${os.hostname()}-${process.pid}`,
    startId = '0',
    batchSize = 10,
    blockMs = 5000,
    claimIdleMs = 60_000,
    claimIntervalMs = 30_000,
    maxDeliveries = 5,
  }) {
    this.redis = redis;
    this.stream = stream;
    this.group = group;
    this.consumerName = consumerName;
    this.startId = startId;
    this.batchSize = batchSize;
    this.blockMs = blockMs;
    this.claimIdleMs = claimIdleMs;
    this.claimIntervalMs = claimIntervalMs;
    this.maxDeliveries = maxDeliveries;

    this.conn = null;
    this.running = false;
    this.loopPromise = null;
    this.lastClaimAt = 0;
    this.stats = { processed: 0, failed: 0, deadLettered: 0 };
  }

  /** Subclasses override. Throw to leave the message pending for retry. */
  // eslint-disable-next-line no-unused-vars
  async handle(event, messageId) {
    throw new Error(`${this.constructor.name}.handle() not implemented`);
  }

  log(...args) {
    console.log(`[${this.group}]`, ...args);
  }

  logError(...args) {
    console.error(`[${this.group}]`, ...args);
  }

  async start() {
    this.conn = this.redis.duplicate();
    await this._ensureGroup();
    this.running = true;
    this.loopPromise = this._loop();
    this.log(`consuming ${this.stream} as ${this.consumerName}`);
  }

  /** Waits for the in-flight message (at most one BLOCK interval) then closes. */
  async stop() {
    this.running = false;
    await this.loopPromise;
    await this.conn?.quit().catch(() => this.conn.disconnect());
  }

  async _ensureGroup() {
    try {
      await this.conn.xgroup('CREATE', this.stream, this.group, this.startId, 'MKSTREAM');
    } catch (err) {
      if (!String(err.message).includes('BUSYGROUP')) throw err;
    }
  }

  async _loop() {
    while (this.running) {
      try {
        if (Date.now() - this.lastClaimAt >= this.claimIntervalMs) {
          this.lastClaimAt = Date.now();
          await this._reclaimStale();
        }

        const res = await this.conn.xreadgroup(
          'GROUP', this.group, this.consumerName,
          'COUNT', this.batchSize,
          'BLOCK', this.blockMs,
          'STREAMS', this.stream, '>',
        );
        if (!res) continue;

        const [[, entries]] = res;
        for (const [id, fields] of entries) {
          // Anything left unprocessed stays pending and is reclaimed later.
          if (!this.running) break;
          await this._process(id, fields);
        }
      } catch (err) {
        if (!this.running) break;
        // Stream or group deleted out from under us (e.g. FLUSHALL in dev).
        if (String(err.message).includes('NOGROUP')) {
          await this._ensureGroup().catch(() => {});
        }
        this.logError('read loop error:', err.message);
        await sleep(1000);
      }
    }
  }

  _parse(fields) {
    for (let i = 0; i < fields.length; i += 2) {
      if (fields[i] === 'data') {
        try {
          return JSON.parse(fields[i + 1]);
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }

  async _process(id, fields) {
    const event = this._parse(fields);
    if (event === undefined) {
      // Retrying can't fix a malformed payload — park it immediately.
      await this._deadLetter(id, fields, 'unparseable payload', 1);
      return;
    }

    try {
      await this.handle(event, id);
      await this.conn.xack(this.stream, this.group, id);
      this.stats.processed++;
    } catch (err) {
      this.stats.failed++;
      this.logError(`message ${id} failed, will retry:`, err.message);
    }
  }

  async _reclaimStale() {
    // [[id, consumer, idleMs, deliveryCount], ...]
    const pending = await this.conn.xpending(
      this.stream, this.group,
      'IDLE', this.claimIdleMs,
      '-', '+', this.batchSize,
    );

    for (const [id, , , deliveries] of pending) {
      if (!this.running) return;

      if (deliveries >= this.maxDeliveries) {
        const [entry] = await this.conn.xrange(this.stream, id, id);
        await this._deadLetter(id, entry?.[1] ?? [], 'max deliveries exceeded', deliveries);
        continue;
      }

      // XCLAIM re-checks min-idle, so if two consumers race for the same id
      // only one gets it back; the other gets an empty array.
      const claimed = await this.conn.xclaim(
        this.stream, this.group, this.consumerName, this.claimIdleMs, id,
      );
      for (const [claimedId, fields] of claimed) {
        if (!fields) {
          // Entry was trimmed away (MAXLEN) while pending — nothing to retry.
          await this.conn.xack(this.stream, this.group, claimedId);
          continue;
        }
        await this._process(claimedId, fields);
      }
    }
  }

  async _deadLetter(id, fields, reason, deliveries) {
    const dataIdx = fields.indexOf('data');
    const data = dataIdx >= 0 ? fields[dataIdx + 1] : '';
    // Not atomic with the XACK: a crash in between just means the entry is
    // dead-lettered twice, which is harmless for a stream humans inspect.
    await this.conn.xadd(
      deadLetterStream(this.stream),
      'MAXLEN', '~', 10_000,
      '*',
      'data', data,
      'originalId', id,
      'group', this.group,
      'reason', reason,
      'deliveries', String(deliveries),
    );
    await this.conn.xack(this.stream, this.group, id);
    this.stats.deadLettered++;
    this.logError(`message ${id} dead-lettered: ${reason}`);
  }

  /**
   * Health numbers for this group. Uses the shared client, not this.conn,
   * because this.conn is usually parked inside a BLOCK.
   *
   * lagSeconds = age gap between the newest entry in the stream and the last
   * entry this group was handed. Should sit near zero; if it climbs, the
   * consumer isn't keeping up.
   */
  async getLag() {
    const [groupsRaw, streamRaw] = await Promise.all([
      this.redis.xinfo('GROUPS', this.stream),
      this.redis.xinfo('STREAM', this.stream),
    ]);
    const group = groupsRaw.map(pairsToObject).find((g) => g.name === this.group);
    const streamInfo = pairsToObject(streamRaw);
    if (!group) return null;

    const lastDelivered = group['last-delivered-id'];
    const lastGenerated = streamInfo['last-generated-id'];
    const lagMs = streamInfo.length > 0 ? Math.max(0, idMs(lastGenerated) - idMs(lastDelivered)) : 0;

    return {
      stream: this.stream,
      group: this.group,
      pending: Number(group.pending),
      lagSeconds: lagMs / 1000,
      ...this.stats,
    };
  }
}

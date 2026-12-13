// packages/data/streams/StreamPublisher.js
//
// Thin XADD wrapper. MAXLEN ~ caps each stream so it can't grow forever;
// the trade-off is that replay (a new consumer group reading from '0') only
// reaches back as far as the cap. '~' lets Redis trim in whole macro-nodes,
// which is much cheaper than an exact trim.

const DEFAULT_MAX_LEN = 100_000;

export class StreamPublisher {
  constructor(redis, { maxLen = DEFAULT_MAX_LEN } = {}) {
    this.redis = redis;
    this.maxLen = maxLen;
  }

  /** @returns {Promise<string>} the stream entry id Redis assigned */
  async publish(stream, event) {
    return this.redis.xadd(
      stream,
      'MAXLEN', '~', this.maxLen,
      '*',
      'data', JSON.stringify(event),
    );
  }
}

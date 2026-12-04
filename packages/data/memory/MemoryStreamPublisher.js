import { jsonCopy } from "./ttlMap.js";

const DEFAULT_MAX_LEN = 100_000;

export class MemoryStreamPublisher {
  constructor({ maxLen = DEFAULT_MAX_LEN } = {}) {
    this.maxLen = maxLen;
    this.events = [];
    this.sequence = 0;
  }

  async publish(stream, event) {
    const id = `${Date.now()}-${++this.sequence}`;
    this.events.push({ id, stream, event: jsonCopy(event) });
    if (this.events.length > this.maxLen) this.events.splice(0, this.events.length - this.maxLen);
    return id;
  }
}

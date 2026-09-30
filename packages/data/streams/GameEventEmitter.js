// packages/data/streams/GameEventEmitter.js
//
// Publishes gameplay facts to Redis Streams for the background workers:
// multiplayer matches (game-server) and singleplayer runs (api).
// XADD doesn't care whether anyone is consuming: if analytics-worker is down,
// entries wait in the stream and are processed when it comes back.
//
// Publishing never throws into gameplay code. A failed XADD (Redis down) is
// logged and the event is lost — acceptable for analytics. If that ever
// becomes unacceptable, the fix is a transactional outbox table, not retries
// here.
//
// Event shapes are documented in packages/data/streams/StreamNames.js.

import { Streams, SessionEventType } from './StreamNames.js';

export class GameEventEmitter {
  /** @param {import('@game-portal/data').StreamPublisher} publisher */
  constructor(publisher) {
    this.publisher = publisher;
  }

  async _publish(stream, event) {
    try {
      return await this.publisher.publish(stream, event);
    } catch (err) {
      console.error(`[GameEventEmitter] failed to publish to ${stream}:`, err.message);
      return null;
    }
  }

  sessionStarted({ sessionId, gameId, userId, regionCode = null, mode, at = Date.now() }) {
    return this._publish(Streams.SESSION_EVENTS, {
      type: SessionEventType.STARTED, sessionId, gameId, userId, regionCode, mode, at,
    });
  }

  sessionEnded({ sessionId, gameId, userId, regionCode = null, mode, durationMs, completed, at = Date.now() }) {
    return this._publish(Streams.SESSION_EVENTS, {
      type: SessionEventType.ENDED, sessionId, gameId, userId, regionCode, mode, durationMs, completed, at,
    });
  }

  /**
   * @param {{ matchId, gameId, regionCode?, startedAt, completedAt?, wasAbandoned?,
   *   playerIds: string[], results: Array<{ userId, placement, outcome, score? }> }} match
   */
  matchCompleted({ completedAt = Date.now(), wasAbandoned = false, regionCode = null, ...match }) {
    return this._publish(Streams.MATCH_COMPLETED, { ...match, regionCode, completedAt, wasAbandoned });
  }

  scoreSubmitted({ submissionId, userId, gameId, leaderboardType, value, sessionId = null,
    sessionDurationMs = null, submittedAt = Date.now() }) {
    return this._publish(Streams.SCORE_SUBMITTED, {
      submissionId, userId, gameId, leaderboardType, value, sessionId, sessionDurationMs, submittedAt,
    });
  }
}

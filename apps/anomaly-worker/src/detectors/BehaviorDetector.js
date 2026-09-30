// "Does the session this score came from look like real play?"
// Cheap checks that need no database access.
//
// minSessionMs is a platform-wide default; very quick games (reaction tests)
// will want a per-game value from the manifest once that exists.

export class BehaviorDetector {
  constructor({ minSessionMs = 2000 } = {}) {
    this.minSessionMs = minSessionMs;
    this.name = 'behavior';
  }

  async detect(submission) {
    const { sessionId, sessionDurationMs } = submission;
    const details = { sessionId: sessionId ?? null, sessionDurationMs: sessionDurationMs ?? null };

    if (!sessionId) {
      return { detector: this.name, severity: 'medium', reason: 'score has no session', details };
    }
    if (Number.isFinite(sessionDurationMs) && sessionDurationMs < this.minSessionMs) {
      return { detector: this.name, severity: 'medium', reason: `session lasted only ${sessionDurationMs}ms`, details };
    }
    return { detector: this.name, severity: 'none', details };
  }
}

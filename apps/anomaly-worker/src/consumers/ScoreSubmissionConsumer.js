// score.submitted → anomaly detection. Same StreamConsumer mechanics as the
// analytics-worker consumers, different stream, separate process.
//
// The score is already on the leaderboard when this runs (submission is never
// blocked on detection); a flag removes it after the fact.

import { StreamConsumer, Streams } from '@game-portal/data';

export class ScoreSubmissionConsumer extends StreamConsumer {
  constructor({ redis, pipeline, flagManager, ...opts }) {
    super({ redis, stream: Streams.SCORE_SUBMITTED, group: 'anomaly:score-submissions', ...opts });
    this.pipeline = pipeline;
    this.flagManager = flagManager;
  }

  async handle(event) {
    const verdict = await this.pipeline.evaluate(event);
    if (!verdict.flagged) return;

    const { leaderboardChanged } = await this.flagManager.flag(event, verdict);
    this.log(
      `flagged submission ${event.submissionId} (user ${event.userId}, game ${event.gameId})`
      + `${leaderboardChanged ? ', best reverted' : ''}: ${verdict.reasons.join(' | ')}`,
    );
  }
}

// session.events (session_ended with completed=true) → per-game daily streak.
//
// Consumes session.events rather than match.completed because game-server
// emits a session per player in every mode, so singleplayer and async games
// build streaks too, not just multiplayer matches.
//
// The streak update is not idempotent (a replay could extend twice), so it
// runs inside runOncePostgres. Job scheduling happens after commit and runs
// even for duplicates — see StreakService.scheduleExpiry.

import { StreamConsumer, Streams, SessionEventType, runOncePostgres } from '@game-portal/data';

export class StreakConsumer extends StreamConsumer {
  constructor({ redis, pool, streakService, ...opts }) {
    super({ redis, stream: Streams.SESSION_EVENTS, group: 'analytics:streaks', ...opts });
    this.pool = pool;
    this.streakService = streakService;
  }

  async handle(event, messageId) {
    if (event.type !== SessionEventType.ENDED || !event.completed) return;
    const { userId, gameId } = event;
    const at = new Date(event.at ?? Date.now());

    const { applied, result } = await runOncePostgres(this.pool, this.group, messageId, (client) =>
      this.streakService.recordQualifyingSession(userId, gameId, at, client),
    );

    const expiryMoved = applied && result.previousExpiresAt
      && new Date(result.previousExpiresAt).getTime() !== new Date(result.expiresAt ?? 0).getTime();
    if (expiryMoved) {
      await this.streakService.cancelExpiry(userId, gameId, result.previousExpiresAt);
    }
    await this.streakService.scheduleExpiry(userId, gameId);
  }
}

// packages/data/streams/StreamNames.js
//
// Single source of truth for Redis Stream names and event shapes. The
// producer (game-server EventEmitter) and every consumer (analytics-worker,
// anomaly-worker) import from here so a renamed field breaks loudly in one
// place instead of silently in three.
//
// Every entry is stored as a single field: `data` = JSON.stringify(event).
// Flat XADD fields can't hold arrays (playerIds, results) without ad-hoc
// encoding, and one JSON field keeps producer and consumer symmetric.

export const Streams = {
  /**
   * One pair of entries per player per play session, in every game mode.
   *
   * { type: 'session_started', sessionId, gameId, userId, regionCode, mode, at }
   * { type: 'session_ended',   sessionId, gameId, userId, regionCode, mode, at,
   *   durationMs, completed }
   *
   * mode: 'multiplayer' | 'singleplayer' | 'async'
   * at:   epoch ms
   */
  SESSION_EVENTS: 'session.events',

  /**
   * One entry per finished match: multiplayer (game-server) or async (api).
   *
   * { matchId, gameId, regionCode, startedAt, completedAt, wasAbandoned,
   *   playerIds: string[],
   *   results: [{ userId, placement, outcome: 'win'|'loss'|'draw', score? }] }
   *
   * placement is 1-based; equal placements are a draw between those players.
   */
  MATCH_COMPLETED: 'match.completed',

  /**
   * One entry per singleplayer score submission, published AFTER the score
   * is already on the leaderboard (scores are never blocked on detection).
   *
   * { submissionId, userId, gameId, leaderboardType, value, sessionId,
   *   sessionDurationMs, submittedAt }
   */
  SCORE_SUBMITTED: 'score.submitted',

  /**
   * One entry per finished multiplayer match, published by the game worker with the game's final
   * state, for a game's own store (for example apps/chess-store writes the chess schema).
   *
   * { matchId, gameId, version, playerIds: string[], reason: 'completed'|'forfeit'|'server_error',
   *   result: { winnerId, reason, scores } | undefined, finalState: <game defined JSON>, endedAt }
   */
  GAME_FINISHED: 'game.finished',
};

export const SessionEventType = {
  STARTED: 'session_started',
  ENDED: 'session_ended',
};

/** Where consumers park messages that failed too many times. */
export function deadLetterStream(stream) {
  return `${stream}.dead`;
}

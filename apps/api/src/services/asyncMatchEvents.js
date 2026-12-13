// apps/api/src/services/asyncMatchEvents.js
// match.completed for a finished async match (see packages/data/streams/StreamNames.js),
// published by the api once the result is saved. Same result shape as multiplayer matches
// (game-server events/MatchEventReporter.js): winners 1 / win, the rest 2 / loss; no winners is
// a draw between everyone who did not resign.

export function toMatchCompletedEvent(match) {
  const winners = new Set(match.winnerIds);
  const resigned = new Set(match.resignedIds ?? []);
  const resultOf = (userId) => {
    if (winners.size === 0) {
      return resigned.has(userId) ? { placement: 2, outcome: 'loss' } : { placement: 1, outcome: 'draw' };
    }
    return winners.has(userId) ? { placement: 1, outcome: 'win' } : { placement: 2, outcome: 'loss' };
  };
  return {
    matchId: match.matchId,
    gameId: match.gameId,
    regionCode: null,
    startedAt: match.createdAt,
    completedAt: match.completedAt ?? match.updatedAt,
    wasAbandoned: false,
    playerIds: match.playerIds,
    results: match.playerIds.map((userId) => ({ userId, ...resultOf(userId) })),
  };
}

// Pure rules for async matches — no I/O, so they're unit-tested directly.
//
// These are the platform's rules only: whose turn it is, and what resigning
// does. Game rules (is this move legal, did it win) are per game and belong
// to a game-specific move processor; until one exists for a game, any move
// is accepted and the game's own `nextState` is stored as-is. That means an
// async match can currently only end by resignation.

/** The next player after `userId` in seat order who hasn't resigned. */
export function nextTurn(playerIds, resignedIds, userId) {
  const active = playerIds.filter((id) => !resignedIds.includes(id));
  if (active.length === 0) return null;
  const start = playerIds.indexOf(userId);
  for (let step = 1; step <= playerIds.length; step++) {
    const candidate = playerIds[(start + step) % playerIds.length];
    if (!resignedIds.includes(candidate)) return candidate;
  }
  return null;
}

/**
 * Apply an accepted move. The caller has already checked turn and version.
 * → the fields to write back
 */
export function applyMove(match, userId, { nextState }) {
  return {
    status: 'active',
    resignedIds: match.resignedIds,
    winnerIds: match.winnerIds,
    currentTurnUserId: nextTurn(match.playerIds, match.resignedIds, userId),
    state: nextState === undefined ? match.state : nextState,
    version: match.version + 1,
    moveCount: match.moveCount + 1,
  };
}

/**
 * Remove a player from the match. When only one player is left they win and
 * the match completes. If it was the resigner's turn, play passes on.
 * → the fields to write back
 */
export function applyResign(match, userId) {
  const resignedIds = [...match.resignedIds, userId];
  const remaining = match.playerIds.filter((id) => !resignedIds.includes(id));
  const completed = remaining.length <= 1;

  let currentTurnUserId = match.currentTurnUserId;
  if (completed) currentTurnUserId = null;
  else if (currentTurnUserId === userId) currentTurnUserId = nextTurn(match.playerIds, resignedIds, userId);

  return {
    status: completed ? 'completed' : 'active',
    resignedIds,
    winnerIds: completed ? remaining : match.winnerIds,
    currentTurnUserId,
    state: match.state,
    version: match.version + 1,
    moveCount: match.moveCount,
  };
}

/** match.completed payload (see packages/data/streams/StreamNames.js). */
export function toMatchCompletedEvent(match) {
  const winners = new Set(match.winnerIds);
  return {
    matchId: match.matchId,
    gameId: match.gameId,
    regionCode: null,
    startedAt: match.createdAt,
    completedAt: match.completedAt ?? match.updatedAt,
    wasAbandoned: false,
    playerIds: match.playerIds,
    results: match.playerIds.map((userId) => ({
      userId,
      placement: winners.has(userId) ? 1 : 2,
      outcome: winners.has(userId) ? 'win' : 'loss',
    })),
  };
}

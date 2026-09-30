// platform rules of async (turn-by-turn) matches, the same for every game: seat order and
// resigning. Pure, no I/O. The game's own rules (legal move, next state, win) are its plugin's.
//
// match: { playerIds, resignedIds, winnerIds, currentTurnUserId, status, state, version, moveCount }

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
 * Remove a player from the match. When only one player is left they win and the match
 * completes. If it was the resigner's turn, play passes on.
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
    status: completed ? "completed" : "active",
    resignedIds,
    winnerIds: completed ? remaining : match.winnerIds,
    currentTurnUserId,
    state: match.state,
    version: match.version + 1,
    moveCount: match.moveCount,
  };
}

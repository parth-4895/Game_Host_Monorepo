// multiplayer matches -> the analytics / anomaly streams (session.events, match.completed)
//
// start: one session_started per player
// end:   one session_ended per player + one match.completed
//
// the event shapes are in packages/data/streams/StreamNames.js. results follow the async
// games (apps/api asyncMatchRules.toMatchCompletedEvent): the winner is placement 1 / win,
// everyone else placement 2 / loss, and winnerId null (a draw) is placement 1 / draw for all.
// a server_error end has no result: it is published as wasAbandoned, which the consumers skip.
//
// never throws: GameEventEmitter logs a failed publish, and gameplay never waits on this.

const sessionId = (roomId, userId) => `${roomId}:${userId}`;

// game result { winnerId, reason, scores } (game-plugin-sdk GamePluginContract) -> stream results
export function toMatchResults(playerIds, result) {
  const winnerId = result?.winnerId ?? null;
  const scores = result?.scores ?? {};
  return playerIds.map((userId) => {
    const entry =
      winnerId === null
        ? { userId, placement: 1, outcome: "draw" }
        : { userId, placement: userId === winnerId ? 1 : 2, outcome: userId === winnerId ? "win" : "loss" };
    if (Number.isFinite(scores[userId])) entry.score = scores[userId];
    return entry;
  });
}

export function toMatchCompletedEvent(room, reason, result, endedAt) {
  const playerIds = room.players.map((p) => p.playerId);
  const wasAbandoned = reason === "server_error" || !result;
  return {
    matchId: room.roomId,
    gameId: room.gameId,
    startedAt: room.gameStartedAt,
    completedAt: endedAt,
    wasAbandoned,
    playerIds,
    results: wasAbandoned ? [] : toMatchResults(playerIds, result),
  };
}

export class MatchEventReporter {
  /** @param {import('./EventEmitter.js').GameEventEmitter} eventEmitter */
  constructor(eventEmitter) {
    this.eventEmitter = eventEmitter;
  }

  matchStarted(room) {
    const at = room.gameStartedAt ?? Date.now();
    return Promise.all(
      room.players.map((p) =>
        this.eventEmitter.sessionStarted({
          sessionId: sessionId(room.roomId, p.playerId),
          gameId: room.gameId,
          userId: p.playerId,
          mode: "multiplayer",
          at,
        }),
      ),
    );
  }

  // room: after endMatch (players still listed, a player who quit is connectionStatus "left")
  matchEnded(room, reason, result, endedAt = Date.now()) {
    const durationMs = Math.max(0, endedAt - (room.gameStartedAt ?? endedAt));
    const sessions = room.players.map((p) =>
      this.eventEmitter.sessionEnded({
        sessionId: sessionId(room.roomId, p.playerId),
        gameId: room.gameId,
        userId: p.playerId,
        mode: "multiplayer",
        durationMs,
        // a player who left (or went AFK) did not finish the match
        completed: reason !== "server_error" && p.connectionStatus !== "left",
        at: endedAt,
      }),
    );
    return Promise.all([
      ...sessions,
      this.eventEmitter.matchCompleted(toMatchCompletedEvent(room, reason, result, endedAt)),
    ]);
  }
}

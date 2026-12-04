// apps/api/src/services/SessionManager.js
//
// Server-timed singleplayer runs. The server stamps the start, so the
// duration handed to the anomaly pipeline (BehaviorDetector checks for
// implausibly short runs) can't be inflated by the client.
//
// Sessions live in Redis with a TTL, so a restart doesn't lose them and a
// run the client never ends simply expires. Ending uses GETDEL: a session
// can be ended — and its score submitted — exactly once.

import { randomUUID } from 'node:crypto';

const SESSION_TTL_SEC = 6 * 60 * 60;
const METADATA_MAX_BYTES = 4096;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const sessionKey = (id) => `sp:session:${id}`;

export class SessionError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
    this.status = status;
  }
}

/** Score rules shared by every singleplayer submission. Throws SessionError. */
export function validateScore(leaderboardType, score, metadata) {
  if (typeof score !== 'number' || !Number.isFinite(score)) {
    throw new SessionError('score must be a finite number', 'INVALID_SCORE');
  }
  if (leaderboardType !== 'score' && score < 0) {
    throw new SessionError(`A ${leaderboardType} value cannot be negative`, 'INVALID_SCORE');
  }
  if (metadata === undefined) return;
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw new SessionError('metadata must be a plain object', 'INVALID_METADATA');
  }
  if (Object.keys(metadata).some((k) => FORBIDDEN_KEYS.has(k))) {
    throw new SessionError('metadata contains forbidden keys', 'INVALID_METADATA');
  }
  if (JSON.stringify(metadata).length > METADATA_MAX_BYTES) {
    throw new SessionError('metadata is larger than 4KB', 'INVALID_METADATA', 413);
  }
}

export class SessionManager {
  constructor({ redis, gameRepo, eventEmitter, scoreSubmissionHandler, releaseService = null, now = () => Date.now() }) {
    this.releaseService=releaseService;
    this.redis = redis;
    this.gameRepo = gameRepo;
    this.eventEmitter = eventEmitter;
    this.scoreSubmissionHandler = scoreSubmissionHandler;
    this.now = now;
  }

  async _requirePlayableGame(gameId) {
    const game = await this.gameRepo.getGameDetail(gameId);
    if (!game || !game.is_enabled) {
      throw new SessionError('Game not found', 'GAME_NOT_FOUND', 404);
    }
    if (game.game_type !== 'singleplayer') {
      throw new SessionError(`${game.game_name} is not a singleplayer game`, 'GAME_TYPE_INVALID');
    }
    return game;
  }

  /** → { sessionId, startedAt } */
  async start(userId, gameId, expectedReleaseId) {
    await this._requirePlayableGame(gameId);

    const sessionId = randomUUID();
    const startedAt = this.now();
    const release=this.releaseService ? await this.releaseService.pinPublished(gameId,'singleplayer',sessionId,
      {expectedReleaseId,expiresAt:startedAt+SESSION_TTL_SEC*1000}) : null;
    const leaderboardType=release?.descriptor.manifest.leaderboardTypes[0];
    await this.redis.set(
      sessionKey(sessionId),
      JSON.stringify({ userId, gameId, startedAt, ...(release?{releaseId:release.id,leaderboardType}:{}) }),
      'EX',
      SESSION_TTL_SEC,
    );

    await this.eventEmitter.sessionStarted({ sessionId, gameId, userId, mode: 'singleplayer', at: startedAt });
    return { sessionId, startedAt, ...(release?{releaseId:release.id}:{}) };
  }

  /**
   * @param {{ completed: boolean, score?: number, metadata?: object }} result
   * → { sessionId, durationMs, score: { submissionId, storedScore, improved } | null }
   */
  async end(userId, sessionId, { completed, score, metadata }) {
    const key = sessionKey(sessionId);
    const raw = await this.redis.get(key);
    const session = raw ? JSON.parse(raw) : null;
    // Someone else's session looks the same as a missing one.
    if (!session || session.userId !== userId) {
      throw new SessionError('Session not found or already ended', 'SESSION_NOT_FOUND', 404);
    }

    const game = await this._requirePlayableGame(session.gameId);
    if(session.releaseId)await this.releaseService?.getPinned(session.releaseId);
    const leaderboardType=session.leaderboardType??game.leaderboard_type;
    if (score !== undefined) validateScore(leaderboardType, score, metadata);

    // Claim the session. If another request ended it between our GET and
    // here, GETDEL returns null and this one backs off.
    if ((await this.redis.getdel(key)) === null) {
      throw new SessionError('Session not found or already ended', 'SESSION_NOT_FOUND', 404);
    }

    const endedAt = this.now();
    const durationMs = Math.max(0, endedAt - session.startedAt);
    await this.eventEmitter.sessionEnded({
      sessionId,
      gameId: session.gameId,
      userId,
      mode: 'singleplayer',
      durationMs,
      completed,
      at: endedAt,
    });

    let submitted = null;
    if (score !== undefined) {
      const { submissionId, storedScore, improved } = await this.scoreSubmissionHandler.submit({
        userId,
        gameId: session.gameId,
        leaderboardType,
        value: score,
        sessionId,
        sessionDurationMs: durationMs,
        metadata: metadata ?? {},
        ...(session.releaseId?{releaseId:session.releaseId}:{}),
      });
      submitted = { submissionId, storedScore, improved };
    }

    if(session.releaseId) await this.releaseService?.releaseReference('singleplayer',sessionId);
    return { sessionId, durationMs, score: submitted };
  }
}

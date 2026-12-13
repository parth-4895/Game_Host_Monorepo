// apps/api/src/services/ScoreService.js
// Per-game player stats the workers produce: streaks (analytics-worker),
// the submission history (game-server), and anomaly flags (anomaly-worker).
// Read-only here.

import { GameError } from './GameService.js';

export class ScoreError extends Error {
  constructor(message, code = "SCORE_ERROR") {
    super(message);
    this.name = "ScoreError";
    this.code = code;
  }
}

const MAX_HISTORY = 100;
const MAX_FLAGS = 200;

function clamp(value, fallback, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : fallback;
}

export class ScoreService {
  constructor({ streakRepo, scoreSubmissionRepo, anomalyFlagRepo, gameService }) {
    this.streakRepo = streakRepo;
    this.scoreSubmissionRepo = scoreSubmissionRepo;
    this.anomalyFlagRepo = anomalyFlagRepo;
    this.gameService = gameService;
  }

  async _requireGame(gameId) {
    try {
      return await this.gameService.getGameDetail(gameId);
    } catch (error) {
      if (error instanceof GameError) throw new ScoreError(error.message, error.code);
      throw error;
    }
  }

  /**
   * The caller's streak on one game. A player who never played gets a zero
   * streak rather than a 404, so clients don't need a special case.
   */
  async getStreak(userId, gameId) {
    await this._requireGame(gameId);
    let streak;
    try {
      streak = await this.streakRepo.get(userId, gameId);
    } catch (error) {
      console.error("[ScoreService.getStreak]", error);
      throw new ScoreError("Error fetching streak", "SCORE_FETCH_FAILED");
    }
    return {
      gameId,
      currentLength: streak?.currentLength ?? 0,
      longestLength: streak?.longestLength ?? 0,
      expiresAt: streak?.expiresAt ?? null,
      graceTokens: streak?.graceTokens ?? null,
    };
  }

  /** The caller's recent submissions for one game, newest first. */
  async getHistory(userId, gameId, limit) {
    await this._requireGame(gameId);
    try {
      const submissions = await this.scoreSubmissionRepo.listRecentByUser(
        userId, gameId, clamp(limit, 20, MAX_HISTORY),
      );
      return { gameId, submissions };
    } catch (error) {
      console.error("[ScoreService.getHistory]", error);
      throw new ScoreError("Error fetching score history", "SCORE_FETCH_FAILED");
    }
  }

  /** Oldest-first queue of open anomaly flags, for moderation. */
  async listOpenFlags(limit) {
    try {
      return { flags: await this.anomalyFlagRepo.listOpen(clamp(limit, 50, MAX_FLAGS)) };
    } catch (error) {
      console.error("[ScoreService.listOpenFlags]", error);
      throw new ScoreError("Error fetching anomaly flags", "SCORE_FETCH_FAILED");
    }
  }
}

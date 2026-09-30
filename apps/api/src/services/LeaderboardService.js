// apps/api/src/services/LeaderboardService.js
// Each game has exactly one board, whose type comes from games.leaderboard_type
// ('time' | 'streak' | 'score' | 'wins'). Callers never pass the type.
// Read-only: scores are written by the game-server (ScoreSubmissionHandler),
// which logs each submission and hands it to the anomaly pipeline.

import { GameError } from './GameService.js';

export class LeaderBoardError extends Error{
  constructor(message,code="LEADERBOARD"){
    super(message);
    this.name="Leaderboard_Error";
    this.code =code;
  }
}

const DEFAULT_PAGE = 20;
const MAX_PAGE     = 100;

function _clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

export class LeaderBoardService{
  constructor({ leaderboardRepo, userService, gameService, friendService }){
    this.leaderboardRepo = leaderboardRepo;
    this.userService = userService;
    this.gameService = gameService;
    this.friendService = friendService;
  }

  // -- Private helpers -------------------------------------------------------

  async _requireUser(userId) {
    const user = await this.userService.getPlayerProfile(userId);
    if (!user) {
      throw new LeaderBoardError("User not found", "LEADERBOARD.USER_NOT_FOUND");
    }
    return user;
  }

  /**
   * Resolve an enabled game and its board type.
   * Translates GameService errors into leaderboard error codes.
   */
  async _requireGame(gameId) {
    try {
      const game = await this.gameService.getGameDetail(gameId);
      return { game, type: game.leaderboard_type };
    } catch (error) {
      if (error instanceof GameError && error.code === "GAME_ID_INVALID") {
        throw new LeaderBoardError("gameId must be a valid uuid", "LEADERBOARD.INVALID_GAMEID");
      }
      if (error instanceof GameError && error.code === "GAME_NOT_FOUND") {
        throw new LeaderBoardError("Game not found", "LEADERBOARD.GAME_NOT_FOUND");
      }
      throw error;
    }
  }

  // -- Read ------------------------------------------------------------------

  /**
   * Global board, paginated. Ranks are 1-based global positions.
   * An empty board returns entries: [] (not an error).
   */
  async getGlobalRank(gameId, { limit, offset } = {}){
    const { type } = await this._requireGame(gameId);
    const safeLimit  = _clampInt(limit, DEFAULT_PAGE, 1, MAX_PAGE);
    const safeOffset = _clampInt(offset, 0, 0, Number.MAX_SAFE_INTEGER);

    try {
      const entries = await this.leaderboardRepo.getGlobal(gameId, type, safeLimit, safeOffset);
      return { gameId, type, limit: safeLimit, offset: safeOffset, entries };
    } catch (error) {
      console.error("[LeaderBoardService.getGlobalRank]", error);
      throw new LeaderBoardError("Error getting leaderboard", "LEADERBOARD.ERROR_GETTING_LEADERBOARD");
    }
  }

  /**
   * The caller and their friends, ranked relative to each other.
   * Only players with a recorded score appear.
   */
  async getFriendRanking(userId, gameId){
    await this._requireUser(userId);
    const { type } = await this._requireGame(gameId);

    let friendIds;
    try {
      friendIds = await this.friendService.getFriendList(userId);
    } catch (error) {
      console.error("[LeaderBoardService.getFriendRanking] friend list", error);
      throw new LeaderBoardError("Error getting friend list", "LEADERBOARD.ERROR_GETTING_FRIEND_LEADERBOARD");
    }

    try {
      const entries = await this.leaderboardRepo.getFriendRanking(gameId, type, [...friendIds, userId]);
      return { gameId, type, entries };
    } catch (error) {
      console.error("[LeaderBoardService.getFriendRanking]", error);
      throw new LeaderBoardError("Error getting friend leaderboard", "LEADERBOARD.ERROR_GETTING_FRIEND_LEADERBOARD");
    }
  }

  /**
   * The caller's personal best and global rank on a game's board.
   * Both are null if they haven't played it.
   */
  async getUserStanding(userId, gameId){
    await this._requireUser(userId);
    const { type } = await this._requireGame(gameId);

    try {
      const [best, rank] = await Promise.all([
        this.leaderboardRepo.getUserBest(userId, gameId, type),
        this.leaderboardRepo.getUserRank(userId, gameId, type),
      ]);
      return { gameId, type, best, rank: rank?.rank ?? null };
    } catch (error) {
      console.error("[LeaderBoardService.getUserStanding]", error);
      throw new LeaderBoardError("Error getting user standing", "LEADERBOARD.ERROR_GETTING_USER_RANK");
    }
  }
}

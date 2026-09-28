
export class GameError extends Error {
  constructor(message, code = "GAME_ERROR") {
    super(message);
    this.name = "GameError";
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GAME_TYPES = ["multiplayer", "singleplayer", "async"];

export class GameService {
  constructor({ gameRepo }) {
    this.gameRepo = gameRepo;
  }

  // -- Private helpers -------------------------------------------------------

  /**
   * Reject malformed ids up front — otherwise Postgres throws
   * "invalid input syntax for type uuid" and the caller sees a 500.
   */
  _assertGameId(gameId) {
    if (!gameId || !UUID_RE.test(gameId)) {
      throw new GameError("gameId must be a valid uuid", "GAME_ID_INVALID");
    }
  }

  // -- Read / query ----------------------------------------------------------

  /**
   * List all enabled games.
   * Optional filters are applied in memory on the cached list:
   *   type — one of GAME_TYPES
   *   tag  — games whose tags array contains this tag
   */
  async getGames({ type, tag } = {}) {
    if (type && !GAME_TYPES.includes(type)) {
      throw new GameError(`type must be one of: ${GAME_TYPES.join(", ")}`, "GAME_TYPE_INVALID");
    }

    let games;
    try {
      games = await this.gameRepo.getGameList();
    } catch (error) {
      console.error("[GameService.getGames]", error);
      throw new GameError("Error fetching games", "GAMES_FETCH_FAILED");
    }

    if (type) {
      games = games.filter(g => g.game_type === type);
    }
    if (tag) {
      games = games.filter(g => Array.isArray(g.tags) && g.tags.includes(tag));
    }
    return games;
  }

  /**
   * Full detail for a single game.
   * Disabled games are hidden from players (reported as not found)
   * unless includeDisabled is set.
   */
  async getGameDetail(gameId, { includeDisabled = false } = {}) {
    this._assertGameId(gameId);

    let game;
    try {
      game = await this.gameRepo.getGameDetail(gameId);
    } catch (error) {
      console.error("[GameService.getGameDetail]", error);
      throw new GameError("Error fetching game", "GAME_FETCH_FAILED");
    }

    if (!game || (!game.is_enabled && !includeDisabled)) {
      throw new GameError("Game not found", "GAME_NOT_FOUND");
    }
    return game;
  }

  /**
   * Whether a game is currently playable.
   * Result shape: { gameId, isEnabled, updatedAt }
   */
  async getGameStatus(gameId) {
    this._assertGameId(gameId);

    let status;
    try {
      status = await this.gameRepo.getGameStatus(gameId);
    } catch (error) {
      console.error("[GameService.getGameStatus]", error);
      throw new GameError("Error fetching game status", "GAME_STATUS_FETCH_FAILED");
    }

    if (!status) {
      throw new GameError("Game is not registered in the catalog", "GAME_NOT_FOUND");
    }
    return {
      gameId: status.game_id,
      isEnabled: status.is_enabled,
      updatedAt: status.updated_timestamp,
    };
  }

  // -- Admin -----------------------------------------------------------------

  /**
   * Enable or disable a game.
   * The game must exist in the Games table first (game_catalog references it).
   */
  async setGameStatus(gameId, isEnabled) {
    this._assertGameId(gameId);
    if (typeof isEnabled !== "boolean") {
      throw new GameError("isEnabled must be a boolean", "GAME_STATUS_INVALID");
    }

    // Throws GAME_NOT_FOUND if the game doesn't exist at all.
    await this.getGameDetail(gameId, { includeDisabled: true });

    try {
      const status = await this.gameRepo.addAndUpdateGameStatus(gameId, isEnabled);
      return {
        gameId: status.game_id,
        isEnabled: status.is_enabled,
        updatedAt: status.updated_timestamp,
      };
    } catch (error) {
      console.error("[GameService.setGameStatus]", error);
      throw new GameError("Error updating game status", "GAME_STATUS_UPDATE_FAILED");
    }
  }
}

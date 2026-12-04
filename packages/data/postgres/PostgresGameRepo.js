import { GameRepository } from "../interfaces/GameRepository.js";

// Games        -> static game metadata (name, players, type, ...)
// game_catalog -> per-game enabled flag, synced by the game-server catalog build.
// A game with no game_catalog row is treated as disabled.
export class PostgresGameRepo extends GameRepository {
  constructor(pool, redis, { publishedReleases = false } = {}) {
    super();
    this.pool = pool;
    this.redis = redis;
    this.publishedReleases=publishedReleases;
  }

  GAME_LIST_KEY = `games:list`;
  DEFAULT_TTL = 24 * 60 * 60;

  _gameDetailKey(gameId) {
    return `games:detail:${gameId}`;
  }

  _toGame(game) {
    const manifest=game.release_manifest;
    return {
      game_id: game.game_id,
      public_name: game.public_name ?? null,
      game_name: manifest?.displayName??game.name,
      game_description: game.description,
      metadata: game.metadata,
      tags: game.tags,
      game_type: game.game_type,
      image_url: game.image_url,
      min_players: manifest?.playerConfig.minPlayers??game.min_players,
      max_players: manifest?.playerConfig.maxPlayers??game.max_players,
    };
  }

  async addAndUpdateGameStatus(gameId, is_enabled) {
    if (!gameId || typeof is_enabled !== "boolean") {
      throw new Error(
        "[PostgresGameRepo]: gameId and a boolean enabled status are required for adding the game to the db",
      );
    }
    try {
      const query = `INSERT INTO game_catalog (game_id, is_enabled, updated_timestamp, created_timestamp)
        VALUES ($1, $2, NOW(), NOW())
        ON CONFLICT (game_id) DO
        UPDATE SET is_enabled = EXCLUDED.is_enabled, updated_timestamp = NOW()
        RETURNING *;`;
      const result = await this.pool.query(query, [gameId, is_enabled]);

      // Both the list and this game's detail embed the enabled state.
      try {
        await this.redis.del(this.GAME_LIST_KEY, this._gameDetailKey(gameId));
      } catch (err) {
        console.warn("[PostgresGameRepo]: Failed to invalidate Redis cache", err);
      }

      return result.rows[0];
    } catch (error) {
      console.error("[PostgresGameRepo]: Error updating game status", error);
      throw new Error("[PostgresGameRepo]: Error updating game status", { cause: error });
    }
  }

  async getGameStatus(gameId) {
    if (!gameId) {
      throw new Error(
        "[PostgresGameRepo]: gameId should be there to get the status of the game",
      );
    }
    const result = await this.pool.query(
      "SELECT * FROM game_catalog WHERE game_id = $1",
      [gameId],
    );
    return result.rows[0] ?? null;
  }

  // Only enabled games are listed.
  async getGameList(ttlSeconds = this.DEFAULT_TTL) {
    const gameKey = this.GAME_LIST_KEY;

    try {
      const cached = this.publishedReleases ? null : await this.redis.get(gameKey);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (err) {
      console.warn("[PostgresGameRepo]: Redis cache read failed, falling back to DB", err);
    }

    const result = await this.pool.query(
      `SELECT g.game_id, g.public_name, g.name, g.description, g.metadata, g.tags, g.game_type,
              g.image_url, g.max_players, g.min_players, r.descriptor->'manifest' AS release_manifest
       FROM Games g
       JOIN game_catalog gc ON gc.game_id = g.game_id
       LEFT JOIN game_releases r ON r.id=g.published_release_id
       WHERE gc.is_enabled = true
       ORDER BY g.name`,
    );
    const gameData = result.rows.map((game) => this._toGame(game));

    try {
      await this.redis.set(gameKey, JSON.stringify(gameData), "EX", ttlSeconds);
    } catch (err) {
      console.warn("[PostgresGameRepo]: Failed to update Redis cache", err);
    }

    return gameData;
  }

  // Returns the game regardless of enabled state (is_enabled is included);
  // the caller decides whether a disabled game should be visible.
  async getGameDetail(gameId) {
    const cacheGameDetailKey = this._gameDetailKey(gameId);

    try {
      const cachedGameDetail = this.publishedReleases ? null : await this.redis.get(cacheGameDetailKey);
      if (cachedGameDetail) {
        return JSON.parse(cachedGameDetail);
      }
    } catch (err) {
      console.warn("[PostgresGameRepo]: Redis cache read failed, falling back to DB", err);
    }

    try {
      const result = await this.pool.query(
        `SELECT g.*, r.descriptor->'manifest' AS release_manifest, COALESCE(gc.is_enabled, false) AS is_enabled
         FROM Games g
         LEFT JOIN game_catalog gc ON gc.game_id = g.game_id
         LEFT JOIN game_releases r ON r.id=g.published_release_id
         WHERE g.game_id = $1`,
        [gameId],
      );

      if (result.rows.length === 0) {
        return null;
      }
      const game = result.rows[0];
      const gameDetail = {
        ...this._toGame(game),
        leaderboard_type: game.release_manifest?.leaderboardTypes[0]??game.leaderboard_type,
        dev_id: game.dev_id,
        is_enabled: game.is_enabled,
        created_at: game.created_at,
        updated_at: game.updated_at,
      };

      try {
        await this.redis.set(cacheGameDetailKey, JSON.stringify(gameDetail), "EX", this.DEFAULT_TTL);
      } catch (err) {
        console.warn("[PostgresGameRepo]: Failed to update game detail cache", err);
      }

      return gameDetail;
    } catch (err) {
      console.error("[PostgresGameRepo]: Error executing getGameDetail", err);
      throw err;
    }
  }
}

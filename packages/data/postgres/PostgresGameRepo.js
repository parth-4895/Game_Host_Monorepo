const { GameRepository } = require("../interfaces/GameRepository.js");

export class GameResgisterRepository extends GameRepository {
  constructor(pool) {
    super();
    this.pool = pool;
  }
  async addAndUpdateGameStatus(gameId, is_enabled) {
    if (!gameId || is_enabled === undefined) {
      throw new Error(
        "[PostgressGameRepo]: gameId and enabled status is required for adding the game to the db",
      );
    }
    const query = `INSERT into game_catalog (game_id,is_enabled,updated_timestamp,created_timestamp) VALUES ($1,$2,NOW(),NOW()) 
    ON CONFLICT (game_id) DO
     UPDATE SET is_enabled=EXCLUDED.is_enabled ,updated_timestamp=NOW();`;
    await this.pool.query(query, [gameId, is_enabled]);
  }
  async getGameStatus(gameId) {
    if (!gameId) {
      throw new Error(
        "[PostgressGameRepo]: gameId should be there to get the status of the game ",
      );
    }
    const result = await this.pool.query(
      "SELECT * FROM game_catalog where game_id=$1",
      [gameId],
    );
    if (result.rows.length===0) {
      throw new Error("[PostgressGameRepo]: cannot be able to find the game ");
    }
    return result.rows[0];
  }
}

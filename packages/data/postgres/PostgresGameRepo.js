const { GameRepository } = require("../interfaces/GameRepository.js");

export class GameResgisterRepository extends GameRepository {
  constructor(pool, redis) {
    super();
    this.pool =pool;
    this.redis =redis;
  }

  GAME_LIST_KEY=`games:list`;
  DEFAULT_TTL= 24*60*60;

  _createGameKey(gameId, type){
    const gameTypeKey =`game:${type}:id:${gameId}`;
    return gameTypeKey;
  }


  async addAndUpdateGameStatus(gameId, is_enabled) {
    if (!gameId || is_enabled === undefined) {
      throw new Error(
        "[PostgressGameRepo]: gameId and enabled status is required for adding the game to the db",
      );
    }
    try{
      const query = `INSERT into game_catalog (game_id,is_enabled,updated_timestamp,created_timestamp) VALUES ($1,$2,NOW(),NOW()) 
    ON CONFLICT (game_id) DO
     UPDATE SET is_enabled=EXCLUDED.is_enabled ,updated_timestamp=NOW();`;
    await this.pool.query(query, [gameId, is_enabled]);

    await this.redis.del(this.GAME_LIST_KEY);
    return 1;
  }catch(error){
    console.error(error);
    throw new Error("[PostgresGameRepo]: Error updating game status", error);
  }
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

  async getGameList(ttlSeconds=this.DEFAULT_TTL){

    const gameKey = this.GAME_LIST_KEY;
    
    try {
      const cached= await this.redis.get(gameKey);
      if(cached){
        return JSON.parse(cached);
      }
    } catch (error) {
      console.warn('[PostgresGameRepo]: Redis cache read failed, falling back to DB', err);
    }

    const result = await this.pool.query(
      "SELECT game_id,name,description,metadata,tags,game_type,image_url,max_players,min_players FROM Games",
    );
    if (result.rows.length===0) {
      throw new Error("[PostgressGameRepo]: cannot be able to find the game ");
    }
    const gameData = result.rows.map((game)=>{
      return{
        game_id: game.game_id,
        game_name:game.name,
        game_description:game.description,
        metadata: game.metadata,
        tags: game.tags,
        game_type: game.game_type,
        image_url: game.image_url,
        min_players: game.min_players,
        max_players: game.max_players
      }
    });

    try{
      await this.redis.set(gameKey, JSON.stringify(gameData), "EX", ttlSeconds);
    }catch(err){
      console.warn('[PostgresGameRepo]: Failed to update Redis cache', err);
    }

    return gameData;

  }

  async getGameDetail(gameId){

    const cacheGameDetailKey = `game:${gameId}`;
    
    try {
      const cachedGameDetail=await this.redis.get(cacheGameDetailKey);
      if(cachedGameDetail){
        return JSON.parse(cachedGameDetail);
      }
    } catch (error) {
      console.warn('[PostgresGameRepo]: Redis cache read failed, falling back to DB', err);
    }
    

    try{
      const result = await this.pool.query(
        `SELECT * 
        FROM Games
        WHERE game_id=$1`,
        [gameId]
      );

      if(result.rows.length===0){
        throw new Error("[PostgressGameRepo]: cannot be able to find the game ");
      }
      gameDetail=result.rows[0];

      try{
        await this.redis.set(cacheGameDetailKey, JSON.stringify(gameDetail), "EX", this.DEFAULT_TTL);
      }catch(error){
        console.error("[PostgressGameRepo]: Error updating game detail cache", error);
      }

      return gameDetail;

    }catch(err){
      console.log("[PostgressGameRepo]: Error executing getGameDetail", err);
      throw err;
    }
  }


}

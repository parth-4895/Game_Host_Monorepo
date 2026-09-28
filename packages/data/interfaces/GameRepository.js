export class GameRepository {


  async addAndUpdateGameStatus(gameId, is_enabled) {
    throw new Error("[GameRepository]: add and update game is not defined");
  }
  async getGameStatus(gameId){
    throw new Error("[GameRepository]: getGamestatus is not implemented")
  }
  async getGameList(ttlSeconds){
    throw new Error("[GameRepository]: getGameList is not implemented")
  }
  async getGameDetail(gameId){
    throw new Error("[GameRepository]: getGameDetail is not implemented")
  }
}

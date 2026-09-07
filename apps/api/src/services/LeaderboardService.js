

export class LeaderBoardError extends Error{
  constructor(message,code="LEADERBOARD"){
    super(message);
    this.name="Leaderboard_Error";
    this.code =code;
  }
}

function _validateMetadata(metadata) {
  // 1. Must be a plain object (not array, null, etc.)
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw new LeaderBoardError('Metadata must be a plain object', 'LEADERBOARD.INVALID_METADATA');
  }

  // 2. Size limit (e.g. max 4 KB serialised)
  const serialized = JSON.stringify(metadata);
  if (serialized.length > 4096) {
    throw new LeaderBoardError('Metadata too large', 'LEADERBOARD.METADATA_TOO_LARGE');
  }

  // 3. Ensure it is JSON‑serialisable (JSON.stringify already proves that,
  //    but BigInt, circular refs, etc. would throw – catch that)
  //    Actually JSON.stringify can throw on circular structures.
  try {
    JSON.stringify(metadata);
  } catch (err) {
    throw new LeaderBoardError('Metadata must be JSON-serialisable', 'LEADERBOARD.INVALID_METADATA');
  }

  // 4. (Optional) Disallow certain keys – e.g. prevent prototype pollution
  //    You can reject keys like "__proto__", "constructor", "prototype"
  if (Object.keys(metadata).some(key => ['__proto__', 'constructor', 'prototype'].includes(key))) {
    throw new LeaderBoardError('Metadata contains forbidden keys', 'LEADERBOARD.INVALID_METADATA');
  }

  // 5. (Optional) If you want to enforce that values are only primitives or arrays/objects
  //    (no functions, symbols, etc.) – JSON.stringify already ignores functions,
  //    but you can explicitly reject them.
  for (const value of Object.values(metadata)) {
    const type = typeof value;
    if (!['string', 'number', 'boolean', 'object'].includes(type) && value !== null) {
      throw new LeaderBoardError('Metadata values must be JSON-safe types', 'LEADERBOARD.INVALID_METADATA');
    }
  }
}

export class LeaderBoardService{
  constructor(leaderboardRepo, userService, gameService, friendService){
    this.leaderboardRepo = leaderboardRepo;
    this.userService = userService;
    this.gameService = gameService;
    this.friendService = friendService;
  }

  async submitEntry(userId, gameId, type, value, metaData={}){
    const user = await this.userService.getPlayerProfile(userId);
    if(!user){
      throw new LeaderBoardError("User not found", "LEADERBOARD.USER_NOT_FOUND")
    }

    const game = await this.gameService.getGameById(gameId);
    if(!game){
      throw new LeaderBoardError("Game not found", "LEADERBOARD.GAME_NOT_FOUND")
    }

    if(type!=='time'||type!=='streak'||type!=='score'||type!=='wins'){
      throw new LeaderBoardError("Leaderboard type not recognised", "LEADERBOARD.INVALID_TYPE");
    }

    const score = Number(value)

    if(isNaN(score)){
      throw new LeaderBoardError("Invalid score value", "LEADERBOARD.INVALID_SCORE")
    }

    try {
      _validateMetadata(metaData);
      await this.leaderboardRepo.submitEntry(userId, gameId, type, value, metaData);
      return 1;
    } catch (error) {
      if(error.code==="LEADERBOARD.INVALID_METADATA" || error.code === "LEADERBOARD.METADATA_TOO_LARGE"){
        throw new LeaderBoardError("Metadata is not acceptable", "LEADERBOARD.INVALID_METADATA")
      }
      
      throw new LeaderBoardError("Error submitting entry", "LEADERBOARD.ERROR_SUBMITTING_ENTRY");
    }
    
  }

  async getGlobalRank(gameId, type, limit, offset){
    const game= await this.gameService.getGameById(gameId);
    if(!game){
      throw new LeaderBoardError("Game not found","LEADERBOARD.GAME_NOT_FOUND")
    }

    if(type!=='time'||type!=='streak'||type!=='score'||type!=='wins'){
      throw new LeaderBoardError("Leaderboard type not recognised", "LEADERBOARD.INVALID_TYPE");
    }

    if(offset<0){
      offset=0;
    }

    const maxlimit= await this.leaderboardRepo.returnMaxLimit();

    if(limit>maxlimit){
      limit=maxlimit;
    }
    
    try{
      const rankedUserInfo = await this.leaderboardRepo.getglobal(gameId,type, limit, offset);

      if(rankedUserInfo.length===0){
        throw new LeaderBoardError("No leaderboard available", "LEADERBOARD.NO_LEADERBOARD");
      }

      return rankedUserInfo;
      
    }catch(error){
      if(error.code==="LEADERBOARD.NO_LEADERBOARD"){
        throw new LeaderBoardError("No leaderboard available", "LEADERBOARD.NO_LEADERBOARD");
      }
      throw new LeaderBoardError("Error getting leaderboard", "LEADERBOARD.ERROR_GETTING_LEADERBOARD");
    }
  }

  async getFriendranking(userId, gameId, type){
    const user = await this.userService.getPlayerProfile(userId);
      if(!user){
        throw new LeaderBoardError("User Not found", "LEADERBOARD.USER_NOT_FOUND");
      }

      const game = await this.gameService.getGameById(gameId);
      if(!game){
        throw new LeaderBoardError("Game not found", "LEADERBOARD.INVALID_GAMEID");
      }

      if(type!=='time'||type!=='streak'||type!=='score'||type!=='wins'){
      throw new LeaderBoardError("Leaderboard type not recognised", "LEADERBOARD.INVALID_TYPE");
      }

      const friendIds = await this.friendService.getFriendList(userId);
      if(friendIds.length===0){
        throw new LeaderBoardError("No friends available", "LEADERBOARD.NO_FRIENDS")
      }

      try{
        const friendRankings= await this.leaderboardRepo.getFriendRanking(gameId, type, friendIds);
        return friendIds
      }catch(error){
        throw new LeaderBoardError("Error getting friend leaderboard", "LEADERBOARD.ERROR_GETTING_FRIEND_LEADERBOARD");
      }

  }

  async getUserRank(userId, gameId, type){
    const user = await this.userService.getPlayerProfile(userId);
      if(!user){
        throw new LeaderBoardError("User Not found", "LEADERBOARD.USER_NOT_FOUND");
      }

      const game = await this.gameService.getGameById(gameId);
      if(!game){
        throw new LeaderBoardError("Game not found", "LEADERBOARD.INVALID_GAMEID");
      }

      if(type!=='time'||type!=='streak'||type!=='score'||type!=='wins'){
      throw new LeaderBoardError("Leaderboard type not recognised", "LEADERBOARD.INVALID_TYPE");
      }

      try {
        const userRank = await this.leaderboardRepo.getUserRank(userId, gameId, type);
        return userRank;
      } catch (error) {
        throw new LeaderBoardError("Error getting user rank", "LEADERBOARD.ERROR_GETTING_USER_RANK");
      }
  }

  async getUserBest(userId, gameId, type){
      const user = await this.userService.getPlayerProfile(userId);
      if(!user){
        throw new LeaderBoardError("User Not found", "LEADERBOARD.USER_NOT_FOUND");
      }

      const game = await this.gameService.getGameById(gameId);
      if(!game){
        throw new LeaderBoardError("Game not found", "LEADERBOARD.INVALID_GAMEID");
      }

      if(type!=='time'||type!=='streak'||type!=='score'||type!=='wins'){
      throw new LeaderBoardError("Leaderboard type not recognised", "LEADERBOARD.INVALID_TYPE");
      }

      try{
        const userBest = await this.leaderboardRepo.getUserBest(userId, gameId, type);
        return userBest;
      }catch(error){
        throw new LeaderBoardError("Error getting user best", "LEADERBOARD.ERROR_GETTING_USER_BEST");
      }
  }
}



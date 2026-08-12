
export class CatalogUtils{
    constructor(catalog){
        this.catalog=catalog;  
    }
    async getGame(gameId){
        const game=this.catalog[gameId];
        if(!game){
            throw new Error("[catalogUtils]: either the game id is wrong or game is not present")
        }
        if(game.status==="DISABLED"){
            throw new Error("[catalogUtils]:the game is disabled ")
        }
        return game;
    }
    


}
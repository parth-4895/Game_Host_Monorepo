export class UserRepository{
  async findById(id){
    throw new Error ("Method 'findById(id) not implemented");
  }

  async findByEmail(email){
    throw new Error ("Method 'findByEmail(email) not implemented");
  }

  async findByUsername(username){
    throw new Error ("Method 'findByUsername(username) not implemented");
  }

  async findManyByIds(ids){
    throw new Error ("Method 'findManyByIds(ids) not implemented");
  }

  async createGuest(displayName){
    throw new Error ("Method 'createGuest(displayName) not implemented");
  }

  async createFromOAuth(profile){
    throw new Error ("Method 'createFromOAuth(profile) not implemented");
  }

  async updateProfile(id, fields){
    throw new Error ("Method 'updateProfile(id,fields) not implemented");
  }

  async convertGuestToFull(id, fields){
    throw new Error ("Method 'convertGuestToFull(id,fields) not implemented");
  }

  async softDelete(id){
    throw new Error ("Method 'softDelete(id) not implemented");
  }

  async touchActivity(id){
    throw new Error ("Method 'touchActivity(id) not implemented");
  }

  async incrementLevel(id, amount){
    throw new Error ("Method 'incrementLevel(id,amount) not implemented");
  }

  async isUsernameAvailable(username){
    throw new Error ("Method 'isUsernameAvailable(username) not implemented");
  }

  async searchByUsername(query, limit){
    throw new Error ("Method 'searchByUsername(query,limit) not implemented");
  }

  async getEnergy(id){
    throw new Error ("Method 'getEnergy(id) not implemented");
  }

  async updateEnergy(id, energy){
    throw new Error ("Method 'updateEnergy(id,energy) not implemented");
  }

}

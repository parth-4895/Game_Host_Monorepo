export class UserRepository{
  async findById(id){
    throw new Error ("Method 'findById(id) not implemented");
  }

  async findByEmail(email){
    throw new Error ("Method 'findByEmail(email) not implemented");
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

  async softDelete(id){
    throw new Error ("Method 'softDelete(id) not implemented");
  }

}
export class AuthAdapter{
  async verifyToken(token){
    throw new Error('verifyToken(token) not implemented');
  }

  async getUser(userId){
    throw new Error('getUser(userId) not implemented');
  }

  async signOut(userId){
    throw new Error('signOut(userId) not implemented');
  }
}
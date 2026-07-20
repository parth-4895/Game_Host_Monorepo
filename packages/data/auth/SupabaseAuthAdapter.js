const  { AuthAdapter } = require("./AuthAdapter");

export class SupabaseAuthAdapter extends AuthAdapter{
  constructor(supabaseClient){
    super();
    this.supabaseClient=supabaseClient;
  }

  async verifyToken(token){
    const {data:user, error} = await this.supabaseClient.auth.api.getUser(token);
    if(error||!user){
      throw new Error('Invalid Token');
    }
    return {id:user.id, email: user.email, ...user};
  }

  async getUser(userId){
    const {data, error} = await this.supabaseClient.from('profiles').select('*').eq('id', userId).single();
    if(error){
      throw error;
    }
    return data;
  }

  async signOut(userId){
    await this.supabaseClient.auth.api.signOut(userId);
  }
}
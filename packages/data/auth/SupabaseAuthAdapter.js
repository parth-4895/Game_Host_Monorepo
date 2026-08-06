import { AuthAdapter } from "./AuthAdapter.js";

class SupabaseAuthAdapter extends AuthAdapter {
  constructor(supabaseClient) {
    super();
    this.supabaseClient = supabaseClient;
  }

  async verifyToken(token) {
    if (!token) return null;

    const { data: user, error } =
      await this.supabaseClient.auth.api.getUser(token);
    if (error || !user) {
      return null; // never throw for auth failures
    }
    return {
      userId: user.id,
      email: user.email,
      metadata: user.user_metadata ?? {},
    };
  }

  async getUser(userId) {
    const { data, error } = await this.supabaseClient
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();

    if (error) {
      return null; // PGRST116 (no rows) or any other lookup failure → not found
    }
    return data;
  }

  async signOut(token) {
    if (!token) return; // nothing to sign out
    await this.supabaseClient.auth.api.signOut(token);
  }
}

export { SupabaseAuthAdapter };

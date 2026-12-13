import { AuthAdapter } from "./AuthAdapter.js";

class SupabaseAuthAdapter extends AuthAdapter {
  constructor(supabaseClient) {
    super();
    this.supabaseClient = supabaseClient;
  }

  async verifyToken(token) {
    if (!token) return null;

    // Supabase v2: auth.api no longer exists — use auth.getUser(token) directly.
    const { data: { user }, error } =
      await this.supabaseClient.auth.getUser(token);
    if (error || !user) {
      return null; // never throw for auth failures
    }
    return {
      userId: user.id,
      email: user.email,
      metadata: user.user_metadata ?? {},
      // Platform role from app_metadata: only the service key (dashboard / admin
      // API) can set it, unlike user_metadata which the user can edit.
      role: user.app_metadata?.role ?? "player",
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
    // auth.admin.signOut(token) is the v2 admin API that actually revokes the
    // JWT server-side. auth.signOut({ scope: 'local' }) only clears the local
    // session on the admin client itself — not useful for revoking a user token.
    await this.supabaseClient.auth.admin.signOut(token);
  }
}

export { SupabaseAuthAdapter };

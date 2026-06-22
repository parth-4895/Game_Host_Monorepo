import { supabase } from "supabase";

/**
 * Triggers Google OAuth login.
 */
export async function login() {
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: window.location.origin,
    },
  });
  if (error) throw error;
  return data;
}

/**
 * Logs out the current user session.
 */
export async function logout() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

/**
 * Signs up a user. If email/password are provided, uses email sign up.
 * Otherwise, triggers Google OAuth sign up (which is equivalent to login).
 */
export async function signup(email, password) {
  if (email && password) {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
    });
    if (error) throw error;
    return data;
  }

  // Fallback to Google OAuth
  return login();
}

/**
 * Retrieves the current logged in user.
 * Attempts to read from the local session first for speed, falling back to getUser().
 */
export async function user() {
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user) {
    return session.user;
  }
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) return null;
  return user;
}

/**
 * Refreshes the active session.
 */
export async function refresh() {
  const { data, error } = await supabase.auth.refreshSession();
  if (error) throw error;
  return data.session;
}

import { useState, useEffect } from "react"
import { AuthContext } from "./authContext";
import { supabase } from "supabase";
import { login, logout, signup, refresh } from "./authApi";

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState("loading"); // loading, authenticated, unauthenticated

  useEffect(() => {
    // Check session on mount
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) {
        setUser(session.user);
        setStatus("authenticated");
      } else {
        setUser(null);
        setStatus("unauthenticated");
      }
    });

    // Listen to active auth session changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (session) {
        setUser(session.user);
        setStatus("authenticated");
      } else {
        setUser(null);
        setStatus("unauthenticated");
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const context = {
    status,
    user,
    login,
    logout,
    signup,
    refresh
  };

  return <AuthContext.Provider value={context}>{children}</AuthContext.Provider>
}
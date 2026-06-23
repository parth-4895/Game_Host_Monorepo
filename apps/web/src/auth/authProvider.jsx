import { useState, useEffect } from "react"
import { AuthContext } from "./authContext";

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState("loading"); // loading, authenticated, unauthenticated

  useEffect(() => {
    // Mock check session on mount using localStorage
    const mockUser = localStorage.getItem("mock_user");
    if (mockUser) {
      setUser(JSON.parse(mockUser));
      setStatus("authenticated");
    } else {
      setUser(null);
      setStatus("unauthenticated");
    }
  }, []);

  const login = async () => {
    // Simulate network delay
    await new Promise(resolve => setTimeout(resolve, 600));
    const newUser = { id: "mock-123", email: "player@example.com", name: "Player One" };
    localStorage.setItem("mock_user", JSON.stringify(newUser));
    setUser(newUser);
    setStatus("authenticated");
    return newUser;
  };

  const logout = async () => {
    localStorage.removeItem("mock_user");
    setUser(null);
    setStatus("unauthenticated");
  };

  const signup = async () => login();
  const refresh = async () => {};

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
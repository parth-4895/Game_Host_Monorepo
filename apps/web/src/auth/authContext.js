import { createContext, useContext } from "react";

export const AuthContext = createContext(null);

export const useAuth = ()=>{
  const context = useContext(AuthContext);

  if(!context){
    throw Error("useAuth must be used with inAuthProvider");
  }
  return context;
}
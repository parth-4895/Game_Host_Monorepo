//Here we define the hook that is to be used by the shell

import { useContext } from "react"
import { FriendsFeedContext } from "./friendsFeedContext"

export function useFriendsFeed(){
  const context = useContext(FriendsFeedContext);

  if(!context){
    throw new Error("useFriendsFeed must be used within a FriendsFeedProvider");
  }
  return context;
}
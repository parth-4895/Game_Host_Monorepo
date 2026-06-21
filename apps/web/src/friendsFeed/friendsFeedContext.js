//something like createContext() and reducer depending on the function
import { createContext, useContext } from "react";

export const initialState={userId:"", displayName:"", status: 'offline'|'in_lobby'|'in_room'|'in_match', gameId:null, roomCode:null};

export const friendsStatusReducer = (state, action)=>{
  //standard reducer function that returns the changed values based on the state and the action
  switch(action.type){

  }
}


export const FriendsFeedContext = createContext(null);
//something like createContext() and reducer depending on the function
import { createContext, useContext } from "react";

export const initialState={friends:[]};

export const friendsStatusReducer = (state, action)=>{
  //standard reducer function that returns the changed values based on the state and the action
  switch(action.type){
    case "CLEAR_FRIENDS":
      return initialState;
      break;

    case "STATUS_CHANGED": {
      // 1. Extract the friend status payload from the SSE event wrapper
      const friendUpdate = action.payload; 
      const { userId } = friendUpdate;

      // 2. Check if this friend already exists in your local array
      const friendExists = state.friends.some(friend => friend.userId === userId);

      if (friendExists) {
        // If they exist, map through and swap out only the matching friend's payload
        return {
          ...state,
          friends: state.friends.map(friend => 
            friend.userId === userId ? friendUpdate : friend
          )
        };
      } else {
        // If they don't exist yet, append the new friend payload to the end of the array
        return {
          ...state,
          friends: [...state.friends, friendUpdate]
        };
      }
    }
  }
}


export const FriendsFeedContext = createContext(null);
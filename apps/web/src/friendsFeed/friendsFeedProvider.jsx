import { useEffect, useReducer, useState } from "react";
import { FriendsFeedContext, initialState } from "./friendsFeedContext";
import { friendsStatusReducer } from "./friendsFeedContext";
import { useAuth } from "../contexts/AuthContext"; // reads useAuth().status internally [cite: 141]
import { respondToInvite, sendInvite } from "./invites/inviteApi";

export function FriendsFeedProvider({ children }) {
  const { status } = useAuth();
  const [friendsStatus, dispatch] = useReducer(friendsStatusReducer, initialState);
  const [connectionStatus, setConnectionStatus] = useState("disconnected");

  useEffect(() => {
    // 1. Guard Clause: Adjust to match your auth system's exact string ('authenticated' or 'authorized')
    if (status !== 'authenticated') {
      dispatch({ type: "CLEAR_FRIENDS" }); // Safely reset state variables via reducer
      setConnectionStatus('disconnected');
      return; 
    }

    setConnectionStatus("connecting");

    // 2. Open the single EventSource connection [cite: 139]
    const eventSource = new EventSource('/api/friends/stream', { withCredentials: true });

    // 3. Match native EventSource property assignments [cite: 146]
    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        setConnectionStatus("connected");
        
        // Dispatches the parsed stream data to update the state [cite: 146]
        dispatch({ type: data.type, payload: data.payload });
      } catch (err) {
        console.error("Malformed SSE payload received:", err);
      }
    };

    // 4. Native connection error tracking [cite: 147]
    eventSource.onerror = () => {
      if (eventSource.readyState === EventSource.CONNECTING) {
        setConnectionStatus("connecting");
        console.log("Transient drop. Native EventSource is auto-reconnecting..."); // No manual loops needed! [cite: 147, 150]
      } else if (eventSource.readyState === EventSource.CLOSED) {
        setConnectionStatus("disconnected");
        console.log("Connection explicitly closed by server.");
      }
    };

    // 5. CRITICAL CLEANUP: Runs when status changes or component unmounts [cite: 148]
    return () => {
      console.log("Cleaning up stream connection.");
      eventSource.close();
    }; //This return statement here executes each time the status changes. First the return statement is called and then the useEffect body is run again. This ensures that the connection is closed before it is opened again.
    
  }, [status]); // Keeps connection open safely across game screens [cite: 108, 140]

  // Construct context object for children components 
  const contextValue = {
    friends: friendsStatus, // Array of FriendStatus object states [cite: 134]
    connectionStatus,
    sendInvite,
    respondToInvite
  };

  return (
    <FriendsFeedContext.Provider value={contextValue}>
      {children}
    </FriendsFeedContext.Provider>
  );
}
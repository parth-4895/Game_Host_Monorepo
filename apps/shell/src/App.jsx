import React, { useState, useEffect } from 'react';
import LobbyScreen from './lobby/LobbyScreen';
import RoomScreen from './lobby/RoomScreen';
import GameFrame from './frame/GameFrame';
import { SocketManager } from './socket/socketManager';
import { socketDispatcher } from './socket/socketDispatcher';
import * as sessionStore from './session/sessionStore';
import { handleStartMatchmaking } from './commands/handleStartMatchmaking';
import { handleCreateRoom } from './commands/handleCreateRoom';

export default function ShellApp({ userId, token, clientId, friendsPresence, onSendInvite, profile }) {
  const [phase, setPhase] = useState('lobby'); // pre_match_setup | lobby | in_room | in_match
  const [socketManager, setSocketManager] = useState(null);
  const [roomState, setRoomState] = useState(null);

  useEffect(() => {
    // The shell handles dispatching WebSocket events
    const onShellEvent = (type, data) => {
      console.log("[ShellApp] Received shell-scoped event:", type, data);
      if (type === 'ROOM_JOINED') {
        setPhase('in_room');
        setRoomState({ roomId: data.roomId, players: [data.player], roomCode: null });
      } else if (type === 'ROOM_CREATED') {
        setPhase('in_room');
        setRoomState({ roomId: data.roomId, roomCode: data.roomCode, players: [] });
      } else if (type === 'ROOM_STATE_UPDATE') {
        setRoomState(data);
      } else if (type === 'MATCH_JOINED') {
        setPhase('in_match');
      }
    };

    const dispatcher = new socketDispatcher({ sessionStore, onShellEvent });

    const manager = new SocketManager({
      wsUrl: "ws://localhost:8080/matchmaking", // Real backend URL
      onMessage: (msg) => dispatcher.dipatch(msg),
      onStateChange: (state) => console.log("[SocketManager] state:", state)
    });

    setSocketManager(manager);

    return () => {
      manager.disconnect();
    };
  }, []);

  const handleQuickMatch = () => {
    if (socketManager) {
      handleStartMatchmaking(socketManager, token);
    }
  };

  const handlePlayWithFriends = () => {
    if (socketManager) {
      handleCreateRoom(socketManager, token, true, 4, {});
    }
  };

  return (
    <div className="relative w-full h-full bg-black text-white font-sans flex items-center justify-center overflow-hidden">
      
      {/* Game Frame always mounted for pre-match setup, per the architecture doc */}
      <div className="absolute inset-0 pointer-events-auto z-0 flex items-center justify-center text-gray-500">
         <GameFrame clientId={clientId} profile={profile} />
         {/* Placeholder visually if GameFrame is empty */}
         <span className="text-sm tracking-widest opacity-30">[IFRAME: PRE-MATCH SETUP]</span>
      </div>

      {/* Shell Overlays based on Phase */}
      <div className={`absolute inset-0 z-10 pointer-events-none flex items-center justify-center transition-colors duration-500 ${phase !== 'in_match' ? 'bg-black/80 backdrop-blur-md' : 'bg-transparent'}`}>
        <div className="pointer-events-auto w-full max-w-4xl p-6">
          
          {phase === 'lobby' && (
            <LobbyScreen 
              friendsPresence={friendsPresence} 
              onSendInvite={onSendInvite} 
              onQuickMatch={handleQuickMatch}
              onPlayWithFriends={handlePlayWithFriends}
            />
          )}

          {phase === 'in_room' && (
            <RoomScreen roomState={roomState} />
          )}

          {phase === 'in_match' && (
            <div className="hidden">
               {/* UI disappears completely to reveal GameFrame underneath */}
            </div>
          )}

        </div>
      </div>
    </div>
  );
}

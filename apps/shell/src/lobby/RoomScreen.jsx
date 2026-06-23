import React from 'react';

export default function RoomScreen({ roomState }) {
  if (!roomState) return null;

  return (
    <div className="bg-gray-800 p-8 rounded-3xl shadow-2xl border border-gray-700 w-full max-w-2xl mx-auto pointer-events-auto">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-3xl font-extrabold text-white">Room {roomState.roomCode ? `#${roomState.roomCode}` : 'Public'}</h2>
        <span className="bg-green-900 text-green-400 px-3 py-1 rounded-full text-sm font-bold animate-pulse">
          Matchmaking...
        </span>
      </div>
      <p className="text-gray-400 mb-6 font-medium">Waiting for players to join...</p>
      
      <div className="space-y-4">
        {roomState.players?.map((player, idx) => (
          <div key={player.userId || idx} className="flex items-center space-x-4 bg-gray-700/50 p-4 rounded-xl border border-gray-600">
            <div className="w-12 h-12 rounded-full bg-gray-600 flex items-center justify-center overflow-hidden shrink-0">
              {player.avatarUrl ? (
                <img src={player.avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
              ) : (
                <span className="font-bold text-lg text-white">{player.displayName?.charAt(0) || '?'}</span>
              )}
            </div>
            <div className="flex-1">
              <p className="font-bold text-white text-lg">{player.displayName || 'Unknown Player'}</p>
              <p className="text-sm text-gray-400">Level {player.level || 1}</p>
            </div>
            <div className="shrink-0 text-sm font-bold text-green-400 bg-green-400/10 px-3 py-1 rounded-lg">
              Ready
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

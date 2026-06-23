import React from 'react';

export default function LobbyScreen({ friendsPresence, onSendInvite, onQuickMatch, onPlayWithFriends }) {
  return (
    <div className="bg-gray-800 p-8 rounded-3xl shadow-2xl border border-gray-700 w-full max-w-2xl mx-auto pointer-events-auto">
      <h2 className="text-3xl font-extrabold text-white mb-6">Game Lobby</h2>
      <div className="flex gap-4 mb-8">
        <button 
          onClick={onQuickMatch} 
          className="flex-1 bg-[#7c3aed] hover:bg-purple-600 text-white py-4 rounded-xl font-bold transition-colors"
        >
          Quick Match
        </button>
        <button 
          onClick={onPlayWithFriends} 
          className="flex-1 bg-gray-700 hover:bg-gray-600 text-white py-4 rounded-xl font-bold transition-colors"
        >
          Play with Friends
        </button>
      </div>

      <div>
        <h3 className="text-xl font-bold text-gray-300 mb-4">Friends Online</h3>
        {friendsPresence && friendsPresence.length > 0 ? (
          <ul className="space-y-3">
            {friendsPresence.filter(f => f.status !== 'offline').map(friend => (
              <li key={friend.userId} className="flex items-center justify-between bg-gray-700/50 p-4 rounded-lg">
                <div className="flex items-center gap-3">
                  <div className="w-2 h-2 rounded-full bg-green-400"></div>
                  <span className="font-semibold text-white">{friend.displayName}</span>
                </div>
                <div className="flex items-center gap-4">
                  <span className="text-xs text-gray-400 uppercase tracking-wide">{friend.status}</span>
                  <button 
                    onClick={() => onSendInvite({ friendUserId: friend.userId, roomCode: 'priv-123', gameId: friend.gameId })}
                    className="text-sm bg-gray-600 hover:bg-gray-500 px-4 py-2 rounded-lg font-bold text-white transition-colors"
                  >
                    Invite
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-gray-500 italic bg-gray-900/50 p-4 rounded-xl text-center">No friends currently online.</p>
        )}
      </div>
    </div>
  );
}

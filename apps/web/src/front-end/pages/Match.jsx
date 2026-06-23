import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAuth } from '../../auth/authContext';
import { useFriendsFeed } from '../../friendsFeed/useFriendsFeed';
import { getMe } from '../../api/userApi';
import { sendInvite } from '../../friendsFeed/invites/inviteApi';

// Import the shell application which owns the matchmaking and socket logic
import ShellApp from 'shell/src/App'; 

export default function Match() {
  const { gameId } = useParams();
  const { user, status } = useAuth();
  const { friends: scopedFriends } = useFriendsFeed(gameId);
  const [profile, setProfile] = useState(null);

  useEffect(() => {
    // Fetch profile for pre-match setup
    if (status === 'authenticated') {
      getMe().then(setProfile).catch(console.error);
    }
  }, [status]);

  if (!profile) return <div className="p-10 text-center flex items-center justify-center h-screen bg-gray-900 text-white font-bold text-xl tracking-widest">LOADING PLAYER DATA...</div>;

  return (
    <div className="w-full h-screen bg-black overflow-hidden relative">
      <ShellApp 
        userId={user.id} 
        token={user.token || 'mock_token'} 
        clientId={gameId} 
        friendsPresence={scopedFriends} 
        onSendInvite={sendInvite} 
        profile={profile}
      />
    </div>
  );
}

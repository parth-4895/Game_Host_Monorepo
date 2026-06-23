import React, { useEffect, useState } from 'react';
import Sidebar from '../components/layout/Sidebar';
import Header from '../components/layout/Header';
import { getMe, updateProfile } from '../../api/userApi';

export default function Profile() {
  const [profile, setProfile] = useState(null);

  useEffect(() => {
    getMe().then(setProfile).catch(console.error);
  }, []);

  return (
    <div className="flex h-screen bg-white text-gray-900 font-sans overflow-hidden">
      <Sidebar />
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header />
        <main className="flex-1 overflow-y-auto bg-gray-50 p-8">
          <h1 className="text-3xl font-extrabold mb-8 text-[#7c3aed]">Player Profile</h1>
          {profile ? (
            <div className="bg-white p-8 rounded-3xl shadow-sm border border-gray-100 max-w-2xl">
              <div className="flex items-center space-x-6 mb-8">
                <img src={profile.avatarUrl} alt="Avatar" className="w-24 h-24 rounded-full shadow-md border-4 border-gray-50" />
                <div>
                  <h2 className="text-2xl font-bold">{profile.displayName}</h2>
                  <p className="text-gray-500 font-medium mt-1">Level {profile.level}</p>
                </div>
              </div>
              <div className="space-y-4">
                <p className="font-semibold text-gray-700">User ID: <span className="font-normal text-gray-500">{profile.userId}</span></p>
                <p className="font-semibold text-gray-700">High Score: <span className="font-normal text-gray-500">{profile.gameData?.highScore}</span></p>
                <p className="font-semibold text-gray-700">Matches Played: <span className="font-normal text-gray-500">{profile.gameData?.matchesPlayed}</span></p>
              </div>
            </div>
          ) : (
            <div>Loading...</div>
          )}
        </main>
      </div>
    </div>
  );
}

import { fetchClient } from "./client";

export async function getMe() {
  await fetchClient("/api/users/me");
  
  // Matches PlayerProfileSchema from @console/sdk-shared/schema.js
  return {
    userId: "mock-123",
    displayName: "Player One",
    isGuest: false,
    avatarUrl: "https://i.pravatar.cc/150?img=11",
    level: 42,
    equippedCosmetics: {
      skin: "default",
      badge: "veteran"
    },
    gameData: {
      highScore: 1000,
      matchesPlayed: 45
    }
  };
}

export async function updateProfile(fields) {
  await fetchClient("/api/users/me", { 
    method: "PUT", 
    body: JSON.stringify(fields) 
  });
  return { ...fields };
}

// apps/api/src/services/UserService.js
// Migrated from apps/server/src/services/userService.js
// Adapted: receives supabaseAdmin via constructor (DI) instead of a direct import.

export class UserService {
  constructor({ supabaseAdmin }) {
    this.supabase = supabaseAdmin;
  }

  /*
  PlayerProfileSchema (reference):
    userId: string (uuid)
    displayName: string
    isGuest: boolean
    avatarUrl: string | null (url)
    level: number (int, non-negative)
    equippedCosmetics: object (max ~5 KB)
    gameData: object (max ~5 KB)
  */

  async getPlayerProfile(userId) {
    const { data: profile, error } = await this.supabase
      .from('users')
      .select('id, user_name, isGuest, avatar_url, level, equippedCosmetics, gameData')
      .eq('id', userId)
      .single();

    if (error || !profile) {
      throw new Error('User not found');
    }

    return {
      userId: profile.id,
      displayName: profile.user_name,
      isGuest: profile.isGuest,
      avatarUrl: profile.avatar_url,
      level: profile.level,
      equippedCosmetics: profile.equippedCosmetics,
      gameData: profile.gameData,
    };
  }
}

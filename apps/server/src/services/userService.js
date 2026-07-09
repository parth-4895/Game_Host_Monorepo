import { supabase } from "../db/supabaseclient";

/*const PlayerProfileSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  isGuest: z.boolean(),
  avatarUrl: z.string().url().nullable(),
  level: z.number().int().nonnegative(),
  equippedCosmetics: maxKbLimit(5),
  gameData: maxKbLimit(5),
});*/

export async function getPlayerProfile(userId){
  const {data:profile, error} = await supabase.from("users").select(
    `id,user_name, isGuest, avatar_url, level, equippedCosmetics, gameData`
  ).eq('id', userId).single()

  if(error|| !profile){
    throw new Error('User not found');
  }

  return {
    userId:profile.id,
    displayName:profile.user_name,
    isGuest:profile.isGuest,
    avatarUrl:profile.avatar_url,
    level:profile.level,
    equippedCosmetics:profile.equippedCosmetics,
    gameData:profile.gameData,
  };
}
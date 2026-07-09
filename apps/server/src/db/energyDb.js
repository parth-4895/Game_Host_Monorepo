import { supabase } from "./supabaseclient";
/**
 * Updates the user's energy fields in the database.
 */
export async function updateUserEnergy(userId, { currentEnergy, lastEnergyUpdatedAt, nextRechargeAt }) {
  const { data, error } = await supabase
    .from('users')
    .update({
      current_energy: currentEnergy,
      last_energy_updated_at: lastEnergyUpdatedAt,
      next_recharge_at: nextRechargeAt
    })
    .eq('id', userId);
  if (error) {
    throw new Error(`Failed to update user energy in database: ${error.message}`);
  }
  return data;
}
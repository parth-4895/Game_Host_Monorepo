/*
  ENERGY_STATUS: z.object({
    current: z.number().int().nonnegative(),
    max: z.number().int().positive(),
    rechargeRatePerMinute: z.number().nonnegative(),
    nextRechargeAt: z.number().nullable(), // unix ms
    lastEnergyUpdatedAt:z.number().nullable()
  }),
  Response for the energy Status command
 */

  import { updateUserEnergy } from "../db/energyDb";
import { supabase } from "../db/supabaseclient";

  export async function getEnergyStatus(userId){
    const {data:energyStatus, error}= await supabase.from('users').select(
      `current_energy, max_energy, energy_recharge_rate_per_minute, next_recharge_at, last_energy_updated_at`
    ).eq('id', userId).single();

    if(error||!energyStatus){
      throw new Error('User energy status not found');
    }

    const {current_energy, max_energy, energy_recharge_rate_per_minute, next_recharge_at, last_energy_updated_at} = energyStatus;

    const now = Date.now();
const lastUpdate = last_energy_updated_at || now;
const timeSinceUpdate = now - lastUpdate;

// 1. Calculate exactly how many ms it takes to get 1 energy point
const msPerEnergy = (1000 * 60) / energy_recharge_rate_per_minute;

// 2. How many WHOLE energy points have been earned?
const energyToAdd = Math.floor(timeSinceUpdate / msPerEnergy);

let newCurrentEnergy = current_energy + energyToAdd;
let newLastEnergyUpdatedAt = lastUpdate;

if (newCurrentEnergy >= max_energy) {
    newCurrentEnergy = max_energy;
    if(current_energy<max_energy)
      {newLastEnergyUpdatedAt = now;} // Capped out, reset clock to now
} else if (energyToAdd > 0) {
    // 3. CRITICAL: Advance the timestamp ONLY by the chunks of time used.
    // This preserves the leftover partial minutes (the remainder)!
    newLastEnergyUpdatedAt = lastUpdate + (energyToAdd * msPerEnergy);
}

// 4. Calculate exactly when the NEXT single energy point will drop
const nextRechargeAt = newCurrentEnergy >= max_energy 
    ? null 
    : newLastEnergyUpdatedAt + msPerEnergy;

if(newCurrentEnergy!==current_energy||newLastEnergyUpdatedAt!==last_energy_updated_at||nextRechargeAt!==next_recharge_at){
  await updateUserEnergy(userId,{
    currentEnergy:newCurrentEnergy,
    lastEnergyUpdatedAt:newLastEnergyUpdatedAt,
    nextRechargeAt:nextRechargeAt
  })
}

return {
  current: newCurrentEnergy,
  max: max_energy,
  rechargeRatePerMinute: energy_recharge_rate_per_minute,
  nextRechargeAt: nextRechargeAt, 
  lastEnergyUpdatedAt: newLastEnergyUpdatedAt, // Send this back to be saved in DB!
};
  }
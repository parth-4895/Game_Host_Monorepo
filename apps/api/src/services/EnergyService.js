// apps/api/src/services/EnergyService.js
// Migrated from apps/server/src/services/energyService.js + src/db/energyDb.js
// Adapted: receives supabaseAdmin via constructor (DI) instead of a direct import.
// The updateUserEnergy helper from energyDb.js has been folded in as a private method.

/*
  Energy Status response shape:
  {
    current: number (int, non-negative),
    max: number (int, positive),
    rechargeRatePerMinute: number (non-negative),
    nextRechargeAt: number | null,   -- unix ms
    lastEnergyUpdatedAt: number | null
  }
*/

export class EnergyService {
  constructor({ supabaseAdmin }) {
    this.supabase = supabaseAdmin;
  }

  /**
   * Persists the three mutable energy fields after a recharge calculation.
   * Folded in from apps/server/src/db/energyDb.js.
   */
  async _updateUserEnergy(userId, { currentEnergy, lastEnergyUpdatedAt, nextRechargeAt }) {
    const { data, error } = await this.supabase
      .from('users')
      .update({
        current_energy: currentEnergy,
        last_energy_updated_at: lastEnergyUpdatedAt,
        next_recharge_at: nextRechargeAt,
      })
      .eq('id', userId);

    if (error) {
      throw new Error(`Failed to update user energy in database: ${error.message}`);
    }
    return data;
  }

  async getEnergyStatus(userId) {
    const { data: energyStatus, error } = await this.supabase
      .from('users')
      .select('current_energy, max_energy, energy_recharge_rate_per_minute, next_recharge_at, last_energy_updated_at')
      .eq('id', userId)
      .single();

    if (error || !energyStatus) {
      throw new Error('User energy status not found');
    }

    const {
      current_energy,
      max_energy,
      energy_recharge_rate_per_minute,
      next_recharge_at,
      last_energy_updated_at,
    } = energyStatus;

    const now = Date.now();
    const lastUpdate = last_energy_updated_at || now;
    const timeSinceUpdate = now - lastUpdate;

    // How many ms it takes to earn a single energy point
    const msPerEnergy = (1000 * 60) / energy_recharge_rate_per_minute;

    // How many WHOLE points have been earned since last update?
    const energyToAdd = Math.floor(timeSinceUpdate / msPerEnergy);

    let newCurrentEnergy = current_energy + energyToAdd;
    let newLastEnergyUpdatedAt = lastUpdate;

    if (newCurrentEnergy >= max_energy) {
      newCurrentEnergy = max_energy;
      if (current_energy < max_energy) {
        newLastEnergyUpdatedAt = now; // Capped out — reset clock to now
      }
    } else if (energyToAdd > 0) {
      // Advance the timestamp only by the chunks of time already consumed.
      // This preserves the leftover partial minutes (the remainder).
      newLastEnergyUpdatedAt = lastUpdate + energyToAdd * msPerEnergy;
    }

    // When will the NEXT single point drop?
    const nextRechargeAt =
      newCurrentEnergy >= max_energy
        ? null
        : newLastEnergyUpdatedAt + msPerEnergy;

    // Only write back if something actually changed
    if (
      newCurrentEnergy !== current_energy ||
      newLastEnergyUpdatedAt !== last_energy_updated_at ||
      nextRechargeAt !== next_recharge_at
    ) {
      await this._updateUserEnergy(userId, {
        currentEnergy: newCurrentEnergy,
        lastEnergyUpdatedAt: newLastEnergyUpdatedAt,
        nextRechargeAt,
      });
    }

    return {
      current: newCurrentEnergy,
      max: max_energy,
      rechargeRatePerMinute: energy_recharge_rate_per_minute,
      nextRechargeAt,
      lastEnergyUpdatedAt: newLastEnergyUpdatedAt,
    };
  }
}

// apps/api/src/services/EnergyService.js
// Backed by PostgresUserRepo (injected). Energy is recharged lazily: nothing
// ticks in the background; each read works out how much has regenerated since
// the last update and writes that back.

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

export class EnergyError extends Error {
  constructor(message, code = "ENERGY_ERROR") {
    super(message);
    this.name = "EnergyError";
    this.code = code;
  }
}

/**
 * Pure recharge calculation — no I/O, so it is easy to test.
 * Energy above max (e.g. from a bonus) is kept, it just doesn't recharge further.
 */
export function computeRecharge(energy, now = Date.now()) {
  const { current, max, rechargeRatePerMinute } = energy;
  const lastUpdate = energy.lastEnergyUpdatedAt ?? now;

  // Full (or over-full), or recharge disabled: nothing accrues, clock follows now.
  if (current >= max || rechargeRatePerMinute <= 0) {
    return { current, lastEnergyUpdatedAt: now, nextRechargeAt: null };
  }

  // How many ms it takes to earn a single energy point
  const msPerEnergy = (1000 * 60) / rechargeRatePerMinute;

  // How many WHOLE points have been earned since last update?
  const energyToAdd = Math.max(0, Math.floor((now - lastUpdate) / msPerEnergy));

  if (current + energyToAdd >= max) {
    return { current: max, lastEnergyUpdatedAt: now, nextRechargeAt: null };
  }

  // Advance the timestamp only by the chunks of time already consumed.
  // This preserves the leftover partial minutes (the remainder).
  const lastEnergyUpdatedAt = lastUpdate + energyToAdd * msPerEnergy;
  return {
    current: current + energyToAdd,
    lastEnergyUpdatedAt,
    nextRechargeAt: lastEnergyUpdatedAt + msPerEnergy,
  };
}

export class EnergyService {
  constructor({ userRepo }) {
    this.userRepo = userRepo;
  }

  async getEnergyStatus(userId) {
    let energy;
    try {
      energy = await this.userRepo.getEnergy(userId);
    } catch (error) {
      console.error("[EnergyService.getEnergyStatus]", error);
      throw new EnergyError("Error fetching energy", "ENERGY_FETCH_FAILED");
    }
    if (!energy) {
      throw new EnergyError("User energy status not found", "ENERGY_NOT_FOUND");
    }

    const next = computeRecharge(energy);

    // Only write back if the stored state actually changed. A full bar whose
    // clock merely moved forward doesn't need persisting.
    const changed =
      next.current !== energy.current ||
      next.nextRechargeAt !== energy.nextRechargeAt ||
      (next.nextRechargeAt !== null && next.lastEnergyUpdatedAt !== energy.lastEnergyUpdatedAt);

    if (changed) {
      try {
        await this.userRepo.updateEnergy(userId, next);
      } catch (error) {
        // The computed value is still correct; it'll be recomputed next read.
        console.error("[EnergyService.getEnergyStatus] write-back failed", error);
      }
    }

    return {
      current: next.current,
      max: energy.max,
      rechargeRatePerMinute: energy.rechargeRatePerMinute,
      nextRechargeAt: next.nextRechargeAt,
      lastEnergyUpdatedAt: next.lastEnergyUpdatedAt,
    };
  }
}

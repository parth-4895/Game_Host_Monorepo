// One-shot delayed job, scheduled by StreakService every time a streak's
// expiresAt changes, firing at exactly that moment.
//
// The job id embeds expiresAt, which makes scheduling idempotent (adding the
// same id twice is a no-op in BullMQ) and lets a superseded job be told
// apart: handleExpiry compares the job's expiresAt with the row's and does
// nothing if the streak was extended after the job was scheduled.

export const STREAK_EXPIRY_JOB = 'streak-expiry';

// BullMQ rejects custom ids containing ':'.
export function streakExpiryJobId(userId, gameId, expiresAt) {
  return `${STREAK_EXPIRY_JOB}_${userId}_${gameId}_${new Date(expiresAt).getTime()}`;
}

export function streakExpiryHandler({ streakService }) {
  return (job) => streakService.handleExpiry(job.data);
}

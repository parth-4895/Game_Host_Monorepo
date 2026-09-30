// Pure streak rules — no I/O, so they're unit-tested directly and shared by
// the StreakConsumer (a session happened) and the StreakExpiryJob (a
// deadline passed). Both paths run resolveExpiry first, so a late or missing
// expiry job can never leave a streak in a wrong state.
//
// Model: rolling periods of `periodMs` (24h) anchored at lastExtendedAt.
//   - A qualifying session ≥ 1 period after lastExtendedAt extends the streak.
//   - A qualifying session inside the current period changes nothing
//     (playing five times today is still one day).
//   - If no session lands before expiresAt (= lastExtendedAt + 2 periods),
//     one grace token is spent per missed period: the streak is kept (not
//     incremented) and the anchor moves forward one period.
//   - No tokens left → the streak breaks (currentLength 0).

export const DEFAULT_STREAK_RULES = {
  periodMs: 24 * 60 * 60 * 1000,
  maxGraceTokens: 2,
};

const t = (d) => (d == null ? null : new Date(d).getTime());
const d = (ms) => (ms == null ? null : new Date(ms));

export function emptyStreak(rules = DEFAULT_STREAK_RULES) {
  return {
    currentLength: 0,
    longestLength: 0,
    lastQualifyingSessionAt: null,
    lastExtendedAt: null,
    expiresAt: null,
    graceTokens: rules.maxGraceTokens,
  };
}

/**
 * Apply any deadlines that have passed by `now`.
 * @returns {{ streak: object, graceTokensUsed: number, broke: boolean }}
 */
export function resolveExpiry(streak, now, rules = DEFAULT_STREAK_RULES) {
  const nowMs = t(now);
  if (!streak || streak.currentLength === 0 || streak.expiresAt == null || nowMs < t(streak.expiresAt)) {
    return { streak, graceTokensUsed: 0, broke: false };
  }

  let anchor = t(streak.lastExtendedAt);
  let expires = t(streak.expiresAt);
  let tokens = streak.graceTokens;
  let used = 0;

  while (expires <= nowMs && tokens > 0) {
    tokens--;
    used++;
    anchor += rules.periodMs;
    expires += rules.periodMs;
  }

  if (expires <= nowMs) {
    return {
      streak: { ...streak, currentLength: 0, lastExtendedAt: null, expiresAt: null, graceTokens: tokens },
      graceTokensUsed: used,
      broke: true,
    };
  }

  return {
    streak: { ...streak, lastExtendedAt: d(anchor), expiresAt: d(expires), graceTokens: tokens },
    graceTokensUsed: used,
    broke: false,
  };
}

/**
 * A qualifying session happened at `at`.
 * @returns {object} the new streak state
 */
export function applyQualifyingSession(streak, at, rules = DEFAULT_STREAK_RULES) {
  const atMs = t(at);
  const { streak: resolved } = resolveExpiry(streak ?? emptyStreak(rules), at, rules);
  const s = { ...resolved };

  // Events can arrive out of order (retries); never move this backwards.
  s.lastQualifyingSessionAt = d(Math.max(atMs, t(s.lastQualifyingSessionAt) ?? -Infinity));

  if (s.currentLength === 0 || s.lastExtendedAt == null) {
    s.currentLength = 1;
    s.lastExtendedAt = d(atMs);
  } else if (atMs - t(s.lastExtendedAt) >= rules.periodMs) {
    s.currentLength += 1;
    s.lastExtendedAt = d(atMs);
  }
  // else: same period (or an older, late-arriving event) — nothing to extend

  s.expiresAt = d(t(s.lastExtendedAt) + 2 * rules.periodMs);
  s.longestLength = Math.max(s.longestLength, s.currentLength);
  return s;
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyQualifyingSession, resolveExpiry, DEFAULT_STREAK_RULES } from '../src/streaks/streakRules.js';

const H = 60 * 60 * 1000;
const T0 = new Date('2026-09-01T10:00:00Z').getTime();
const at = (hours) => new Date(T0 + hours * H);

test('first session starts a streak of 1 that expires 48h later', () => {
  const s = applyQualifyingSession(null, at(0));
  assert.equal(s.currentLength, 1);
  assert.equal(s.longestLength, 1);
  assert.equal(s.expiresAt.getTime(), at(48).getTime());
  assert.equal(s.graceTokens, DEFAULT_STREAK_RULES.maxGraceTokens);
});

test('a second session in the same 24h period does not extend', () => {
  let s = applyQualifyingSession(null, at(0));
  s = applyQualifyingSession(s, at(5));
  assert.equal(s.currentLength, 1);
  assert.equal(s.expiresAt.getTime(), at(48).getTime());
  assert.equal(s.lastQualifyingSessionAt.getTime(), at(5).getTime());
});

test('a session 24-48h later extends and moves the deadline', () => {
  let s = applyQualifyingSession(null, at(0));
  s = applyQualifyingSession(s, at(30));
  assert.equal(s.currentLength, 2);
  assert.equal(s.expiresAt.getTime(), at(78).getTime());
});

test('missing a period spends a grace token instead of breaking', () => {
  const s = applyQualifyingSession(null, at(0));
  const { streak, graceTokensUsed, broke } = resolveExpiry(s, at(50));
  assert.equal(broke, false);
  assert.equal(graceTokensUsed, 1);
  assert.equal(streak.currentLength, 1);
  assert.equal(streak.graceTokens, DEFAULT_STREAK_RULES.maxGraceTokens - 1);
  assert.equal(streak.expiresAt.getTime(), at(72).getTime());
});

test('running out of grace tokens breaks the streak', () => {
  const s = { ...applyQualifyingSession(null, at(0)), graceTokens: 0 };
  const { streak, broke } = resolveExpiry(s, at(49));
  assert.equal(broke, true);
  assert.equal(streak.currentLength, 0);
  assert.equal(streak.expiresAt, null);
  assert.equal(streak.longestLength, 1);
});

test('a late session after a missed deadline uses grace then extends', () => {
  let s = applyQualifyingSession(null, at(0));
  // Expiry job never ran; the next session arrives 60h later.
  s = applyQualifyingSession(s, at(60));
  assert.equal(s.graceTokens, DEFAULT_STREAK_RULES.maxGraceTokens - 1);
  assert.equal(s.currentLength, 2);
});

test('a session after the streak broke starts over at 1, keeping longest', () => {
  let s = applyQualifyingSession(null, at(0));
  s = applyQualifyingSession(s, at(30));
  s = { ...s, graceTokens: 0 };
  s = applyQualifyingSession(s, at(200));
  assert.equal(s.currentLength, 1);
  assert.equal(s.longestLength, 2);
});

test('an older, late-arriving event never moves state backwards', () => {
  let s = applyQualifyingSession(null, at(0));
  s = applyQualifyingSession(s, at(30));
  const before = { ...s };
  s = applyQualifyingSession(s, at(1));
  assert.equal(s.currentLength, before.currentLength);
  assert.equal(s.lastQualifyingSessionAt.getTime(), at(30).getTime());
  assert.equal(s.expiresAt.getTime(), before.expiresAt.getTime());
});

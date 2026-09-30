-- Daily play streak per user per game (rolling 24h periods, not calendar
-- days — there is no per-user timezone yet). Rules live in
-- apps/analytics-worker/src/streaks/streakRules.js.
--
-- last_extended_at: when current_length was last incremented
-- expires_at:       last_extended_at + 48h; past this the streak breaks
--                   unless a grace token covers the missed period
CREATE TABLE streaks(
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id UUID NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  current_length INT NOT NULL DEFAULT 0 CHECK (current_length >= 0),
  longest_length INT NOT NULL DEFAULT 0 CHECK (longest_length >= 0),
  last_qualifying_session_at TIMESTAMPTZ,
  last_extended_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  grace_tokens INT NOT NULL DEFAULT 2 CHECK (grace_tokens >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (user_id, game_id)
);

CREATE INDEX idx_streaks_game_length ON streaks(game_id, current_length DESC);

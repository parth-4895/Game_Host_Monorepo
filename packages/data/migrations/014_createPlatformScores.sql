-- Cross-game platform score per user, fed by match.completed.
-- Point values live in apps/analytics-worker/src/consumers/PlatformScoreConsumer.js.
CREATE TABLE platform_scores(
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  score BIGINT NOT NULL DEFAULT 0,
  matches_played INT NOT NULL DEFAULT 0,
  wins INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_platform_scores_score ON platform_scores(score DESC);

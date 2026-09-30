-- One row per submission the anomaly pipeline flagged. submission_id is
-- UNIQUE so reprocessing the same score.submitted message is a no-op by
-- construction (ON CONFLICT DO NOTHING) rather than needing a dedupe ledger.
CREATE TABLE anomaly_flags(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL UNIQUE REFERENCES score_submissions(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id UUID NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  leaderboard_type TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  reasons TEXT[] NOT NULL DEFAULT '{}'::text[],
  detector_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ
);

CREATE INDEX idx_anomaly_flags_user ON anomaly_flags(user_id);
CREATE INDEX idx_anomaly_flags_open ON anomaly_flags(created_at) WHERE status = 'open';

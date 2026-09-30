CREATE TABLE leaderboard_scores(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id UUID NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  leaderboard_type TEXT NOT NULL,
  score DOUBLE PRECISION NOT NULL,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  played_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_user_game_leaderboard UNIQUE (user_id, game_id, leaderboard_type)
);

CREATE INDEX leaderboard_inx_score ON leaderboard_scores(game_id, leaderboard_type, score DESC);

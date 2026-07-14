CREATE TABLE leaderboard_scores(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) NOT NULL ON DELETE CASCADE,
  game_id UUID REFERENCES games(id) NOT NULL ON DELETE CASCADE,
  leaderboard_type TEXT NOT NULL, 
  score DOUBLE PRECISION NOT NULL,
  metadata JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPZ NOT NULL DEFAULT now(),
  played_at TIMESTAMPZ NOT NULL,
  updated_at TIMESTAMPZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_user_game_leaderboard UNIQUE (user_id, game_id, leaderboard_type)
);

CREATE INDEX leaderboard_inx_user_game_type ON leaderboard_scores(user_id,game_id,leaderboard_type);

CREATE INDEX leaderboard_inx_score ON leaderboard_scores(game_id, leaderboard_type, score DESC);
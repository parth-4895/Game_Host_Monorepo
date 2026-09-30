-- Every singleplayer score submission, not just the personal best.
-- leaderboard_scores keeps only the best per user/game/type, so without this
-- log a score later flagged as cheating has already overwritten the player's
-- genuine previous best. FlagManager recomputes the best from the rows here
-- that are still 'accepted'.
CREATE TABLE score_submissions(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  game_id UUID NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  leaderboard_type TEXT NOT NULL,
  value DOUBLE PRECISION NOT NULL,
  session_id TEXT,
  session_duration_ms INT CHECK (session_duration_ms >= 0),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'accepted' CHECK (status IN ('accepted', 'flagged')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Restoring a best: this user's accepted submissions for one board.
CREATE INDEX idx_score_submissions_user_board
  ON score_submissions(user_id, game_id, leaderboard_type, status);
-- Distribution stats + velocity checks: recent submissions for one board.
CREATE INDEX idx_score_submissions_board_time
  ON score_submissions(game_id, leaderboard_type, submitted_at DESC);

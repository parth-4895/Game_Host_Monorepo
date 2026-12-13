-- Async (turn-by-turn) matches: players take turns over hours or days, so the
-- whole match lives in Postgres rather than in game-server memory.
--
-- state:   game-defined JSON; the platform stores it without looking inside.
-- version: bumped on every accepted move. A move must name the version it was
--          made against (optimistic concurrency), so two tabs or a stale
--          client can't both apply a move to the same position.
CREATE TABLE async_matches(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id UUID NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  player_ids UUID[] NOT NULL CHECK (cardinality(player_ids) BETWEEN 2 AND 8),
  resigned_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  winner_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  current_turn_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INT NOT NULL DEFAULT 0 CHECK (version >= 0),
  move_count INT NOT NULL DEFAULT 0 CHECK (move_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

-- "My active games for this game": player_ids @> ARRAY[user]
CREATE INDEX idx_async_matches_players ON async_matches USING GIN (player_ids);
CREATE INDEX idx_async_matches_game_status ON async_matches(game_id, status);

-- Append-only move log, for replays and for reviewing disputes.
CREATE TABLE async_moves(
  match_id UUID NOT NULL REFERENCES async_matches(id) ON DELETE CASCADE,
  seq INT NOT NULL,               -- 1-based; equals the match version it produced
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  move JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (match_id, seq)
);

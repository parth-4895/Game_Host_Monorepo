-- Chess keeps its finished games in its own schema, apart from the platform's `public` tables.
-- Written by apps/chess-store (a direct Postgres connection) from the game.finished stream; nothing
-- else writes here. The schema is not exposed through Supabase's REST API (Settings > API > Exposed
-- schemas lists only public), and RLS is on with no policies, so the anon / authenticated keys
-- cannot read or write it even if it were exposed.
--
-- player ids are Supabase auth user ids, stored as plain uuids (no FK to public.users) so that a
-- player without a profile row can never make a finished game fail to save.
CREATE SCHEMA chess;

CREATE TABLE chess.matches(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code TEXT NOT NULL,                         -- the game-server's room id (the short code); reused once a room is gone, so not a key
  stream_id TEXT NOT NULL UNIQUE,                  -- the game.finished stream entry: a redelivered event saves nothing twice
  white_id UUID NOT NULL,
  black_id UUID NOT NULL,
  winner_id UUID,                                  -- NULL for a draw
  result TEXT NOT NULL CHECK (result IN ('white', 'black', 'draw')),
  reason TEXT NOT NULL,                            -- checkmate, resignation, forfeit, stalemate, ...
  move_count INT NOT NULL CHECK (move_count >= 0),
  final_board TEXT NOT NULL,                       -- 64 chars a1..h8, white upper case, "." empty
  game_version TEXT NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "my games": white_id or black_id = user
CREATE INDEX idx_chess_matches_white ON chess.matches(white_id, ended_at DESC);
CREATE INDEX idx_chess_matches_black ON chess.matches(black_id, ended_at DESC);

-- every move, in order, for replays
CREATE TABLE chess.moves(
  match_id UUID NOT NULL REFERENCES chess.matches(id) ON DELETE CASCADE,
  ply INT NOT NULL CHECK (ply >= 1),               -- 1 = white's first move
  san TEXT NOT NULL,                               -- "Nf3", "O-O", "Qh4#"
  from_sq TEXT NOT NULL,
  to_sq TEXT NOT NULL,
  PRIMARY KEY (match_id, ply)
);

ALTER TABLE chess.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE chess.moves ENABLE ROW LEVEL SECURITY;

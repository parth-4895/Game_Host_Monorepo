-- Schema for Tic-Tac-Toe WebSocket + Dev-Kit Postgres Adapter example

CREATE TABLE IF NOT EXISTS ttt_matches (
  match_id TEXT PRIMARY KEY,
  game_id UUID NOT NULL,
  version TEXT NOT NULL,
  reason TEXT NOT NULL,
  winner_id TEXT NULL,
  player_ids JSONB NOT NULL,
  board JSONB NULL,
  move_count INT NOT NULL DEFAULT 0,
  transport_used TEXT NOT NULL DEFAULT 'websocket',
  ended_at TIMESTAMPTZ NOT NULL,
  raw_event JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ttt_events (
  id BIGSERIAL PRIMARY KEY,
  stream_name TEXT NOT NULL,
  message_id TEXT NULL,
  payload JSONB NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ttt_events_stream_msg
  ON ttt_events (stream_name, message_id)
  WHERE message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ttt_scores (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL,
  game_id UUID NOT NULL,
  leaderboard_type TEXT NOT NULL DEFAULT 'wins',
  score NUMERIC NOT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

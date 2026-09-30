CREATE TYPE game_type AS ENUM('multiplayer', 'singleplayer', 'async');
CREATE TYPE leaderboard AS ENUM('time', 'streak', 'wins', 'score');

CREATE TABLE games(
  game_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  max_players INT NOT NULL,
  min_players INT NOT NULL,
  dev_id UUID NOT NULL REFERENCES developers(dev_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata JSONB DEFAULT '{}'::jsonb,
  tags TEXT[] DEFAULT '{}'::text[],
  game_type game_type NOT NULL,
  leaderboard_type leaderboard NOT NULL,
  description TEXT NOT NULL,
  image_url TEXT NOT NULL,

  CHECK (min_players >= 1 AND max_players >= min_players)
);

CREATE INDEX idx_games_dev_id ON games(dev_id);

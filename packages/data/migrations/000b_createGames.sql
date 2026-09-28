CREATE TYPE GAME_TYPE AS ENUM('multiplayer', 'singleplayer', 'async');
CREATE TYPE LEADERBOARD AS ENUM('time', 'streak', 'wins', 'score');

CREATE TABLE Games(
  game_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  max_players INT NOT NULL,
  min_players INT NOT NULL,
  dev_id UUID NOT NULL REFERENCES Developers(dev_id),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  metadata JSONB DEFAULT '{}'::jsonb,
  tags TEXT [] DEFAULT '{}'::text[],
  game_type GAME_TYPE NOT NULL,
  leaderboard_type LEADERBOARD NOT NULL,
  description TEXT NOT NULL,
  image_url TEXT NOT NULL
);

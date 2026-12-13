-- Per-game enabled flag, synced by the game-server catalog build.
-- A game with no row here is treated as disabled.
CREATE TABLE game_catalog(
  game_id UUID PRIMARY KEY REFERENCES games(game_id) ON DELETE CASCADE,
  is_enabled BOOLEAN NOT NULL DEFAULT false,
  created_timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_timestamp TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_game_catalog_enabled ON game_catalog(game_id) WHERE is_enabled;

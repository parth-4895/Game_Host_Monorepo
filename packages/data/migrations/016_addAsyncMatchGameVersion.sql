-- Async matches run their game's server logic in the game-server (async/AsyncMoveProcessor.js).
-- A match stays on the game version it was created with, like a room does; null = the latest.
ALTER TABLE async_matches ADD COLUMN game_version TEXT;

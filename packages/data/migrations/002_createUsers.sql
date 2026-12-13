-- users.id is the Supabase auth user id for full accounts (authMiddleware puts
-- that id on req.user). Guests are created here directly, so there is no FK to
-- auth.users and the id has its own default.
--
-- No IF NOT EXISTS on purpose: if a legacy users table (user_name, isGuest, ...)
-- already exists this should fail loudly rather than silently keep the old shape.
CREATE TABLE users(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE,
  username TEXT NOT NULL,
  display_name TEXT,
  avatar_url TEXT,
  is_guest BOOLEAN NOT NULL DEFAULT false,
  level INT NOT NULL DEFAULT 0 CHECK (level >= 0),
  equipped_cosmetics JSONB NOT NULL DEFAULT '{}'::jsonb,
  game_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  oauth_provider TEXT,
  oauth_provider_id TEXT,

  -- Energy (see EnergyService for the recharge maths)
  current_energy INT NOT NULL DEFAULT 5 CHECK (current_energy >= 0),
  max_energy INT NOT NULL DEFAULT 5 CHECK (max_energy > 0),
  energy_recharge_rate_per_minute NUMERIC NOT NULL DEFAULT 0.2 CHECK (energy_recharge_rate_per_minute >= 0),
  last_energy_updated_at TIMESTAMPTZ,
  next_recharge_at TIMESTAMPTZ,

  last_active_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Usernames are unique case-insensitively among live accounts; a soft-deleted
-- user frees their username. The repo relies on this raising 23505.
CREATE UNIQUE INDEX users_username_lower_live_idx
  ON users (lower(username)) WHERE deleted_at IS NULL;

CREATE INDEX users_email_lower_idx ON users (lower(email));

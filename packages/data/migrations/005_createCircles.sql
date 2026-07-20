CREATE TABLE circles(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL DEFAULT substring(md5(random()::text) FROM 1 FOR 10),
  type TEXT NOT NULL CHECK(type IN ('open', 'closed', 'private')),
  host_id UUID NOT NULL REFERENCES users(id),
  creator_id UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPZ NOT NULL DEFAULT now(),
  stats JSONB DEFAULT '{}'::jsonb,
  mem_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_circles_host ON circles(host_id);
CREATE INDEX idx_circles_memcount ON circles(mem_count);

CREATE TABLE circle_members(
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('member', 'co-host', 'host')),
  circle_id UUID NOT NULL REFERENCES circles(id),
  joined_at TIMESTAMPZ NOT NULL DEFAULT now(),

  CONSTRAINT uq_circle_user UNIQUE(circle_id, member_id)
);

CREATE INDEX idx_member_id ON circle_members(member_id);

CREATE TABLE head_to_head (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    circle_id   UUID NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
    user_a      UUID NOT NULL REFERENCES users(id),
    user_b      UUID NOT NULL REFERENCES users(id),
    game_id     UUID NOT NULL REFERENCES games(id),
    stats       JSONB DEFAULT '{}'::jsonb,   -- wins, losses, draws, etc.
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Force canonical ordering: user_a < user_b
    CONSTRAINT chk_user_order CHECK (user_a < user_b),
    -- One row per pair per game per circle
    CONSTRAINT uq_head_to_head UNIQUE (circle_id, user_a, user_b, game_id)
);

CREATE INDEX idx_h2h_user_a ON head_to_head(user_a);
CREATE INDEX idx_h2h_user_b ON head_to_head(user_b);
CREATE INDEX idx_h2h_full ON head_to_head(circle_id, user_a, user_b, game_id);